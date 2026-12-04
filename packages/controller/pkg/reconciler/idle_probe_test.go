package reconciler

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/stretchr/testify/assert"
)

// TEST_OVERVIEW: the busy probe is the controller's only read of a guest's own word about whether it is idle, and a reclaim or a hibernation acts on that word. So it takes an answer only from a request that succeeded, and only as much of it as a status is.
// TEST_SCENARIO: the guest answers with an idle status, so the Agent is idle and answered.
func TestIdleProbe_TakesAnIdleStatusFromASuccessfulAnswer(t *testing.T) {
	idle, answered := idleProbeAnswering(t, http.StatusOK, `{"idle":true,"keptProcesses":0}`)

	assert.True(t, idle)
	assert.True(t, answered)
}

// TEST_SCENARIO: the guest answers a failure with a body that still says idle, as a proxy or a half-started runtime may. The answer proves nothing either way.
func TestIdleProbe_IgnoresAnAnswerThatFailed(t *testing.T) {
	idle, answered := idleProbeAnswering(t, http.StatusInternalServerError, `{"idle":true}`)

	assert.False(t, idle)
	assert.False(t, answered)
}

// TEST_SCENARIO: an Agent with background work reports it in its status, which is far larger than a bare one. The whole answer is read, so a busy Agent is not mistaken for a silent one, and an idle one with that much to report still reads as idle.
func TestIdleProbe_ReadsAStatusThatCarriesBackgroundWork(t *testing.T) {
	body := `{"idle":true,"backgroundWork":{"items":[{"id":"1","command":"` + strings.Repeat("x", 256<<10) + `"}]}}`
	idle, answered := idleProbeAnswering(t, http.StatusOK, body)

	assert.True(t, answered)
	assert.True(t, idle)
}

// TEST_SCENARIO: the guest answers the question with a redirect. The address it names is never asked, so a service behind the guest cannot answer for it.
func TestIdleProbe_FollowsNoRedirect(t *testing.T) {
	asked := false
	behind := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		asked = true
		_, _ = w.Write([]byte(`{"idle":true}`))
	}))
	t.Cleanup(behind.Close)
	front := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Redirect(w, &http.Request{}, behind.URL, http.StatusFound)
	}))
	t.Cleanup(front.Close)

	idle, answered := readIdleStatus(context.Background(), front.URL+"/api/status")

	assert.False(t, asked, "the address the guest redirects to is never asked")
	assert.False(t, answered)
	assert.False(t, idle)
}

// TEST_SCENARIO: the guest is the guest, and whatever it sends is read by the controller's own process. A body far larger than a status is not read whole: the probe stops at its limit and the guest's remaining output never enters the controller.
func TestIdleProbe_ReadsNoMoreThanAStatus(t *testing.T) {
	chunk := []byte(`{"idle":false,"openLinks":0}` + strings.Repeat(" ", 32<<10))
	var written atomic.Int64
	var askedToClose atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		askedToClose.Store(req.Close)
		w.WriteHeader(http.StatusOK)
		for i := 0; i < (64<<20)/len(chunk); i++ {
			n, err := w.Write(chunk)
			written.Add(int64(n))
			if err != nil {
				return
			}
		}
	}))
	t.Cleanup(srv.Close)

	idle, answered := readIdleStatus(context.Background(), srv.URL+"/api/status")

	assert.Less(t, written.Load(), int64(8<<20), "the probe stops reading at its limit, so the rest of the body is never sent")
	assert.True(t, askedToClose.Load(), "the connection is closed, so no drain follows the read")
	assert.True(t, answered, "a guest that answered and then talked past the question was running when it was asked")
	assert.False(t, idle)
}

// TEST_SCENARIO: the guest sends a successful header and then less body than it declared, as a runtime killed mid-answer does. It was up when it was asked, so a roll must not read the broken answer as an idle silence.
func TestIdleProbe_TakesABrokenAnswerAsRunning(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Length", "100")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"idle":`))
	}))
	t.Cleanup(srv.Close)

	idle, answered := readIdleStatus(context.Background(), srv.URL+"/api/status")

	assert.True(t, answered)
	assert.False(t, idle)
}

func idleProbeAnswering(t *testing.T, status int, body string) (idle, answered bool) {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	return readIdleStatus(context.Background(), srv.URL+"/api/status")
}
