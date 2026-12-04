package telemetry

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
	"go.opentelemetry.io/otel/trace/noop"
)

func TestWrapTransportIdentityWhenDisabled(t *testing.T) {
	exportEnabled.Store(false)
	rt := http.DefaultTransport
	assert.Equal(t, rt, WrapTransport(rt))
	assert.Nil(t, WrapTransport(nil))
}

func TestWrapTransportInstrumentsWhenEnabled(t *testing.T) {
	exportEnabled.Store(true)
	t.Cleanup(func() { exportEnabled.Store(false) })
	wrapped := WrapTransport(http.DefaultTransport)
	assert.NotEqual(t, http.DefaultTransport, wrapped)
	assert.NotNil(t, WrapTransport(nil))
}

/* TEST_SCENARIO: the controller calls the Kubernetes API on behalf of `team-a`'s Agent, whose pod, Secret and Service are all named after it. Each such call must show up as the API operation it performs, so one object is not a span name of its own and nothing the trace store indexes names a tenant's object. */
func TestWrapTransportNamesSpansByOperation(t *testing.T) {
	rec := tracetest.NewSpanRecorder()
	otel.SetTracerProvider(sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(rec)))
	t.Cleanup(func() { otel.SetTracerProvider(noop.NewTracerProvider()) })
	exportEnabled.Store(true)
	t.Cleanup(func() { exportEnabled.Store(false) })

	rt := WrapTransport(roundTripFunc(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader("{}"))}, nil
	}))

	for _, tc := range []struct {
		scenario string
		method   string
		target   string
		want     string
	}{
		{"a namespaced get", http.MethodGet, "/api/v1/namespaces/team-a/secrets/agent-7-credentials", "GET secrets"},
		{"a namespaced list", http.MethodGet, "/api/v1/namespaces/team-a/pods", "LIST pods"},
		{"a cluster-scoped get", http.MethodGet, "/api/v1/nodes/node-1", "GET nodes"},
		{"a cluster-scoped list", http.MethodGet, "/api/v1/nodes", "LIST nodes"},
		{"a namespace object", http.MethodGet, "/api/v1/namespaces/team-a", "GET namespaces"},
		{"a subresource", http.MethodPatch, "/api/v1/namespaces/team-a/pods/agent-7-abc12/resize", "PATCH pods/resize"},
		{"a group path", http.MethodGet, "/apis/platform.dam.io/v1/namespaces/team-a/agents/agent-7", "GET agents"},
		{"a create", http.MethodPost, "/apis/platform.dam.io/v1/namespaces/team-a/agents", "POST agents"},
		{"a watch", http.MethodGet, "/api/v1/namespaces/team-a/pods?resourceVersion=42&watch=true", "WATCH pods"},
		{"the guest status probe", http.MethodGet, "http://agent-7-abc12.team-a.svc:8080/api/status", "GET /api"},
	} {
		t.Run(tc.scenario, func(t *testing.T) {
			rec.Reset()
			req, err := http.NewRequestWithContext(context.Background(), tc.method, tc.target, nil)
			require.NoError(t, err)

			resp, err := rt.RoundTrip(req)
			require.NoError(t, err)
			resp.Body.Close()

			spans := rec.Ended()
			require.Len(t, spans, 1)
			assert.Equal(t, tc.want, spans[0].Name())
			for _, a := range spans[0].Attributes() {
				assert.NotContains(t, a.Value.String(), "agent-7")
				assert.NotContains(t, a.Value.String(), "team-a")
			}
		})
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
