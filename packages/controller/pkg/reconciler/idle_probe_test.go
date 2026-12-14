package reconciler

import (
	"bytes"
	"compress/gzip"
	"context"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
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
	prefix := []byte(`{"idle":true}`)
	spaces := bytes.Repeat([]byte(" "), 32<<10)
	var written atomic.Int64
	var askedToClose atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		askedToClose.Store(req.Close)
		w.WriteHeader(http.StatusOK)
		n, err := w.Write(prefix)
		written.Add(int64(n))
		if err != nil {
			return
		}
		for i := 0; i < (64<<20)/len(spaces); i++ {
			n, err := w.Write(spaces)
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

// TEST_SCENARIO: the guest sends a successful header and then less body than it declared, as a runtime killed mid-answer does, even when the partial bytes already form valid idle JSON. It was up when it was asked, so a roll must not read the broken answer as an idle silence or as idle.
func TestIdleProbe_TakesABrokenAnswerAsRunning(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Length", "100")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"idle":true}`))
	}))
	t.Cleanup(srv.Close)

	idle, answered := readIdleStatus(context.Background(), srv.URL+"/api/status")

	assert.True(t, answered)
	assert.False(t, idle)
}

// TEST_SCENARIO: the guest answers with a non-200 2xx status such as 206 Partial Content carrying valid idle JSON. Only a 200 status is parsed; any other 2xx is treated as answered and running.
func TestIdleProbe_TreatsPartialContentAsRunning(t *testing.T) {
	idle, answered := idleProbeAnswering(t, http.StatusPartialContent, `{"idle":true}`)

	assert.True(t, answered)
	assert.False(t, idle)
}

// TEST_SCENARIO: the guest answers 200 with invalid UTF-8 bytes inside another field alongside "idle":true. The probe rejects invalid UTF-8 as answered and running rather than idle.
func TestIdleProbe_RejectsInvalidUTF8AsRunning(t *testing.T) {
	body := append(append([]byte(`{"idle":true,"note":"`), 0xff), []byte(`"}`)...)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(body)
	}))
	t.Cleanup(srv.Close)

	idle, answered := readIdleStatus(context.Background(), srv.URL+"/api/status")

	assert.True(t, answered)
	assert.False(t, idle)
}

// TEST_SCENARIO: the guest sends "idle":false alongside a different-cased "IDLE":true key. Only the exact lowercase "idle" key counts, so the probe reports running rather than idle.
func TestIdleProbe_MatchesOnlyTheExactIdleKey(t *testing.T) {
	idle, answered := idleProbeAnswering(t, http.StatusOK, `{"idle":false,"IDLE":true}`)

	assert.True(t, answered)
	assert.False(t, idle)
}

// TEST_SCENARIO: the guest answers 200 with complete HTTP framing but malformed JSON. Because the guest answered at all, a roll that treats silence as idle must read this as running rather than unanswered.
func TestIdleProbe_TakesMalformedJSONAnswerAsRunning(t *testing.T) {
	idle, answered := idleProbeAnswering(t, http.StatusOK, `{"idle":`)

	assert.True(t, answered)
	assert.False(t, idle)
}

// TEST_SCENARIO: the reconciler test suite replaces http.DefaultTransport in TestMain with an off-machine guard. The probe's shared transport clone must be created lazily after TestMain runs so it inherits that guard rather than capturing the unguarded transport at package init.
func TestIdleProbe_ClonesDefaultTransportAfterTestMain(t *testing.T) {
	defaultTransport, ok := http.DefaultTransport.(*http.Transport)
	require.True(t, ok)

	probeTransport, ok := idleProbeTransport().(*http.Transport)
	require.True(t, ok)

	assert.True(t, probeTransport.DisableCompression)
	assert.Equal(
		t,
		reflect.ValueOf(defaultTransport.Proxy).Pointer(),
		reflect.ValueOf(probeTransport.Proxy).Pointer(),
		"the probe's transport must inherit the Proxy guard installed on http.DefaultTransport by TestMain",
	)
}

// TEST_SCENARIO: the guest answers with a gzip-encoded body, whether tiny or withheld behind flushed headers. The probe asks for identity encoding, never decompresses the wire bytes, and rejects the unexpected Content-Encoding header immediately without waiting for the body or its read deadline.
func TestIdleProbe_TreatsAGzipEncodedAnswerAsRunning(t *testing.T) {
	var small bytes.Buffer
	gz := gzip.NewWriter(&small)
	_, err := gz.Write([]byte(`{"idle":true}`))
	require.NoError(t, err)
	require.NoError(t, gz.Close())

	var seenAcceptEncoding atomic.Value
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		seenAcceptEncoding.Store(req.Header.Get("Accept-Encoding"))
		w.Header().Set("Content-Encoding", "gzip")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(small.Bytes())
	}))
	t.Cleanup(srv.Close)

	idle, answered := readIdleStatus(context.Background(), srv.URL+"/api/status")

	assert.Equal(t, "identity", seenAcceptEncoding.Load(), "the probe requests identity encoding so transport compression stays off")
	assert.True(t, answered, "a guest answering with an unexpected Content-Encoding was running when asked")
	assert.False(t, idle, "a gzip-encoded answer is never decompressed and taken for idle")

	release := make(chan struct{})
	withheld := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		w.Header().Set("Content-Encoding", "gzip")
		w.WriteHeader(http.StatusOK)
		if flusher, ok := w.(http.Flusher); ok {
			flusher.Flush()
		}
		select {
		case <-release:
		case <-req.Context().Done():
		}
	}))
	t.Cleanup(func() {
		close(release)
		withheld.Close()
	})

	start := time.Now()
	idle, answered = readIdleStatus(context.Background(), withheld.URL+"/api/status")
	elapsed := time.Since(start)

	assert.True(t, answered, "flushed gzip headers identify a running guest without waiting for a body")
	assert.False(t, idle)
	assert.Less(t, elapsed, time.Second, "the probe rejects the Content-Encoding header immediately, well before its 3s read deadline")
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
