package telemetry

import (
	"context"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/codes"
	metricnoop "go.opentelemetry.io/otel/metric/noop"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"
	"go.opentelemetry.io/otel/sdk/metric/metricdata"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
	tracenoop "go.opentelemetry.io/otel/trace/noop"
)

func TestWrapTransportIdentityWhenDisabled(t *testing.T) {
	exportEnabled.Store(false)
	rt := http.DefaultTransport
	assert.Equal(t, rt, WrapTransport(rt))
	assert.Nil(t, WrapTransport(nil))
	assert.Nil(t, WrapProbeTransport(nil))
}

func TestWrapTransportInstrumentsWhenEnabled(t *testing.T) {
	exportEnabled.Store(true)
	t.Cleanup(func() { exportEnabled.Store(false) })
	wrapped := WrapTransport(http.DefaultTransport)
	assert.NotEqual(t, http.DefaultTransport, wrapped)
	assert.NotNil(t, WrapTransport(nil))
	assert.NotNil(t, WrapProbeTransport(nil))
}

/* TEST_SCENARIO: the controller calls the Kubernetes API on behalf of `team-a`'s Agent, whose pod, Secret and Service are all named after it. Each such call must show up as the API operation it performs, so one object is not a span name of its own and nothing the trace store indexes names a tenant's object. */
func TestWrapTransportNamesSpansByOperation(t *testing.T) {
	rec := recordSpans(t)
	rt := WrapTransport(okTransport())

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
		{"a discovery request", http.MethodGet, "/api/v1", "GET other"},
		{"a version request", http.MethodGet, "/version", "GET other"},
	} {
		t.Run(tc.scenario, func(t *testing.T) {
			rec.Reset()
			req, err := http.NewRequestWithContext(context.Background(), tc.method, tc.target, nil)
			require.NoError(t, err)

			roundTrip(t, rt, req)

			spans := rec.Ended()
			require.Len(t, spans, 1)
			assert.Equal(t, tc.want, spans[0].Name())
			assertNoIdentity(t, spans[0])
		})
	}
}

/* TEST_SCENARIO: the idle probe dials `agent-7-abc12.team-a.svc`, and the guest it reaches may answer with a redirect to a path of its own choosing. Every hop must report the same name, since a hop names a host or a path an Agent controls, and that name must not be the object. */
func TestWrapProbeTransportUsesOneNameOnEveryHop(t *testing.T) {
	rec := recordSpans(t)
	rt := WrapProbeTransport(okTransport())

	for _, target := range []string{
		"http://agent-7-abc12.team-a.svc:8080/api/status",
		"http://agent-7-abc12.team-a.svc:8080/api/v1/namespaces/team-a/secrets/agent-7-credentials",
	} {
		rec.Reset()
		req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, target, nil)
		require.NoError(t, err)

		roundTrip(t, rt, req)

		spans := rec.Ended()
		require.Len(t, spans, 1)
		assert.Equal(t, "agent status probe", spans[0].Name())
		assertNoIdentity(t, spans[0])
	}
}

/* TEST_SCENARIO: a client metric keeps a series per attribute set, so the probe's host — one per Agent — must not reach a metric or an exemplar. The probe records none, while the API client, whose host the install sets, still records them. */
func TestProbeTransportRecordsNoClientMetrics(t *testing.T) {
	reader := sdkmetric.NewManualReader()
	otel.SetMeterProvider(sdkmetric.NewMeterProvider(sdkmetric.WithReader(reader)))
	t.Cleanup(func() { otel.SetMeterProvider(metricnoop.NewMeterProvider()) })
	exportEnabled.Store(true)
	t.Cleanup(func() { exportEnabled.Store(false) })

	probe, err := http.NewRequestWithContext(context.Background(), http.MethodGet, "http://agent-7-abc12.team-a.svc:8080/api/status", nil)
	require.NoError(t, err)
	roundTrip(t, WrapProbeTransport(okTransport()), probe)
	assert.Empty(t, collectedMetrics(t, reader))

	api, err := http.NewRequestWithContext(context.Background(), http.MethodGet, "https://kubernetes.default.svc/api/v1/namespaces/team-a/pods", nil)
	require.NoError(t, err)
	roundTrip(t, WrapTransport(okTransport()), api)
	assert.Contains(t, collectedMetrics(t, reader), "http.client.request.duration")
}

/* TEST_SCENARIO: a failed call's status description reaches the trace store beside the object it names — otelhttp writes the error text there, and a DNS failure quotes the Agent's host. The span says that the call failed and the caller still gets the error. */
func TestFailedCallStatusCarriesNoErrorText(t *testing.T) {
	rec := recordSpans(t)
	rt := WrapTransport(roundTripFunc(func(*http.Request) (*http.Response, error) {
		return nil, &net.DNSError{Err: "no such host", Name: "agent-7-abc12.team-a.svc"}
	}))
	req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, "/api/v1/namespaces/team-a/pods/agent-7-abc12", nil)
	require.NoError(t, err)

	_, err = rt.RoundTrip(req)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "agent-7-abc12")

	spans := rec.Ended()
	require.Len(t, spans, 1)
	assert.Equal(t, "GET pods", spans[0].Name())
	assert.Equal(t, codes.Error, spans[0].Status().Code)
	assert.Empty(t, spans[0].Status().Description)
	assert.Empty(t, spans[0].Events())
	assertNoIdentity(t, spans[0])
}

func assertNoIdentity(t *testing.T, span sdktrace.ReadOnlySpan) {
	t.Helper()
	for _, a := range span.Attributes() {
		assert.NotContains(t, a.Value.String(), "agent-7")
		assert.NotContains(t, a.Value.String(), "team-a")
	}
	for _, e := range span.Events() {
		for _, a := range e.Attributes {
			assert.NotContains(t, a.Value.String(), "agent-7")
		}
	}
}

func recordSpans(t *testing.T) *tracetest.SpanRecorder {
	t.Helper()
	rec := tracetest.NewSpanRecorder()
	otel.SetTracerProvider(sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(rec)))
	t.Cleanup(func() { otel.SetTracerProvider(tracenoop.NewTracerProvider()) })
	exportEnabled.Store(true)
	t.Cleanup(func() { exportEnabled.Store(false) })
	return rec
}

func collectedMetrics(t *testing.T, reader *sdkmetric.ManualReader) []string {
	t.Helper()
	var rm metricdata.ResourceMetrics
	require.NoError(t, reader.Collect(context.Background(), &rm))
	var names []string
	for _, sm := range rm.ScopeMetrics {
		for _, m := range sm.Metrics {
			names = append(names, m.Name)
		}
	}
	return names
}

func okTransport() http.RoundTripper {
	return roundTripFunc(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Header: http.Header{}, Body: io.NopCloser(strings.NewReader("{}"))}, nil
	})
}

func roundTrip(t *testing.T, rt http.RoundTripper, req *http.Request) {
	t.Helper()
	resp, err := rt.RoundTrip(req)
	require.NoError(t, err)
	resp.Body.Close()
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
