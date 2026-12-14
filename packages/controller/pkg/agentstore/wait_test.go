package agentstore

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/kubernetes/fake"
	"k8s.io/client-go/rest"
)

const testMarker = "platform-agent-store"

func markerConfigMap(data map[string]string) *corev1.ConfigMap {
	return &corev1.ConfigMap{
		ObjectMeta: metav1.ObjectMeta{Name: testMarker, Namespace: "default"},
		Data:       data,
	}
}

// TEST_OVERVIEW: The controller's startup waits out the window in which the switch has written the
// TEST_OVERVIEW: marker but not yet absorbed the custom resources, so a controller upgraded together
// TEST_OVERVIEW: with its switch starts instead of refusing. Any other refusal, and a store that never
// TEST_OVERVIEW: finishes switching, still answers the first read or the bound.

// TEST_SCENARIO: The marker says crd while the absorb runs, then postgres with its stamp: the wait
// TEST_SCENARIO: must keep reading and return the switched marker, so the unchanged refusal accepts it.
func TestWaitForAbsorbReturnsTheSwitchedMarker(t *testing.T) {
	client := fake.NewClientset(markerConfigMap(map[string]string{MarkerKey: ModeCRD}))
	go func() {
		time.Sleep(30 * time.Millisecond)
		_, _ = client.CoreV1().ConfigMaps("default").Update(context.Background(),
			markerConfigMap(map[string]string{MarkerKey: ModePostgres, KeyAbsorbed: "2026-10-24T00:00:00Z"}),
			metav1.UpdateOptions{})
	}()

	marker, err := WaitForAbsorb(context.Background(), client, "default", testMarker, ModePostgres, time.Second, 5*time.Millisecond)
	if err != nil {
		t.Fatalf("WaitForAbsorb returned %v, want the switched marker", err)
	}
	if marker[MarkerKey] != ModePostgres || marker[KeyAbsorbed] == "" {
		t.Fatalf("WaitForAbsorb returned %v, want the postgres marker with its absorb stamp", marker)
	}
	if refusal := Refusal(ModePostgres, marker); refusal != "" {
		t.Fatalf("the waited-for marker still refuses the postgres mode: %s", refusal)
	}
}

// TEST_SCENARIO: A switch that never finishes absorbing: the wait must give up at its bound and return
// TEST_SCENARIO: the marker it last read, so the refusal exits the controller with today's message.
func TestWaitForAbsorbGivesUpAtTheBound(t *testing.T) {
	client := fake.NewClientset(markerConfigMap(map[string]string{MarkerKey: ModeCRD}))

	start := time.Now()
	marker, err := WaitForAbsorb(context.Background(), client, "default", testMarker, ModePostgres, 30*time.Millisecond, 5*time.Millisecond)
	elapsed := time.Since(start)
	if err != nil {
		t.Fatalf("WaitForAbsorb returned %v, want the unabsorbed marker", err)
	}
	if elapsed < 30*time.Millisecond {
		t.Fatalf("WaitForAbsorb returned after %s, before its bound", elapsed)
	}
	if marker[MarkerKey] != ModeCRD {
		t.Fatalf("WaitForAbsorb returned %v, want the marker it last read", marker)
	}
	if refusal := Refusal(ModePostgres, marker); refusal == "" {
		t.Fatal("an unabsorbed store no longer refuses the postgres mode")
	}
}

// TEST_SCENARIO: A build on the custom resources reading a switched marker is another refusal, not a
// TEST_SCENARIO: waiting case: the first read must return, and nothing may be read again.
func TestWaitForAbsorbReturnsAtOnceForAnotherRefusal(t *testing.T) {
	client := fake.NewClientset(markerConfigMap(map[string]string{MarkerKey: ModePostgres, KeyAbsorbed: "2026-10-24T00:00:00Z"}))
	client.ClearActions()

	marker, err := WaitForAbsorb(context.Background(), client, "default", MarkerName("platform"), ModeCRD, time.Minute, time.Second)
	if err != nil {
		t.Fatalf("WaitForAbsorb returned %v, want the switched marker", err)
	}
	if marker[MarkerKey] != ModePostgres {
		t.Fatalf("WaitForAbsorb returned %v, want the marker it read", marker)
	}
	var reads int
	for _, action := range client.Actions() {
		if action.GetVerb() == "get" {
			reads++
		}
	}
	if reads != 1 {
		t.Fatalf("WaitForAbsorb read the marker %d times, want 1", reads)
	}
}

func hangingMarkerServer(t *testing.T, answers int) kubernetes.Interface {
	t.Helper()
	var served atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if int(served.Add(1)) > answers {
			<-r.Context().Done()
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(&corev1.ConfigMap{
			TypeMeta:   metav1.TypeMeta{APIVersion: "v1", Kind: "ConfigMap"},
			ObjectMeta: metav1.ObjectMeta{Name: testMarker, Namespace: "default"},
			Data:       map[string]string{MarkerKey: ModeCRD},
		})
	}))
	t.Cleanup(server.Close)
	client, err := kubernetes.NewForConfig(&rest.Config{Host: server.URL})
	if err != nil {
		t.Fatal(err)
	}
	return client
}

// TEST_SCENARIO: The marker answers once with crd, then every read hangs until its caller gives up. The
// TEST_SCENARIO: bound must end the hanging read, not the startup probe, and return the marker last read,
// TEST_SCENARIO: which the refusal still turns into today's exit.
func TestWaitForAbsorbBoundsAHangingRead(t *testing.T) {
	client := hangingMarkerServer(t, 1)

	start := time.Now()
	marker, err := WaitForAbsorb(context.Background(), client, "default", testMarker, ModePostgres, 200*time.Millisecond, 10*time.Millisecond)
	elapsed := time.Since(start)
	if err != nil {
		t.Fatalf("WaitForAbsorb returned %v, want the marker it last read", err)
	}
	if elapsed > 2*time.Second {
		t.Fatalf("WaitForAbsorb returned after %s, long after its 200ms bound", elapsed)
	}
	if marker[MarkerKey] != ModeCRD {
		t.Fatalf("WaitForAbsorb returned %v, want the marker it last read", marker)
	}
	if refusal := Refusal(ModePostgres, marker); refusal == "" {
		t.Fatal("an unabsorbed store no longer refuses the postgres mode")
	}
}

// TEST_SCENARIO: The very first marker read hangs. There is no marker to refuse on, so the bound must end
// TEST_SCENARIO: the read with its error, which the caller exits on.
func TestWaitForAbsorbFailsAFirstReadThatHangs(t *testing.T) {
	client := hangingMarkerServer(t, 0)

	start := time.Now()
	_, err := WaitForAbsorb(context.Background(), client, "default", testMarker, ModePostgres, 200*time.Millisecond, 10*time.Millisecond)
	if err == nil {
		t.Fatal("WaitForAbsorb accepted a marker it never read")
	}
	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Fatalf("WaitForAbsorb returned after %s, long after its 200ms bound", elapsed)
	}
}
