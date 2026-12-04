package telemetry

import (
	"context"
	"net/http"
	"strings"
	"sync/atomic"

	"go.opentelemetry.io/contrib/instrumentation/net/http/otelhttp"
	"go.opentelemetry.io/otel"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	"go.opentelemetry.io/otel/metric"
	"go.opentelemetry.io/otel/metric/noop"
	"go.opentelemetry.io/otel/trace"
)

var exportEnabled atomic.Bool

/* UNIT_BOUNDARY_DESCRIPTION: every call this transport carries becomes one client span named by the API operation it performs — `GET secrets`, `LIST pods`, `PATCH pods/resize`, `WATCH agents` — and never by the object it touches, because a pod, Secret or Agent name is not an operation: it would make one span name per object, and it would put an agent's name into a platform trace, which docs/architecture/observability.md forbids. The URL and the peer name carry the same names, so those spans leave both out, and a failure's status says only that it failed, since otelhttp puts the error text — a host name or a path — beside the code. */
func WrapTransport(rt http.RoundTripper) http.RoundTripper {
	return wrapTransport(rt, operationName, otel.GetMeterProvider())
}

/* UNIT_BOUNDARY_DESCRIPTION: the instrumented client of a call to one Agent's own Service, such as the idle probe's `/api/status`: its host is that Agent's name and a guest may redirect it, so every hop reports one fixed span name, and it records no client metrics, whose `server.address` otelhttp derives from that host and which no option lets a caller replace. */
func WrapProbeTransport(rt http.RoundTripper) http.RoundTripper {
	return wrapTransport(rt, func(*http.Request) string { return "agent status probe" }, noop.NewMeterProvider())
}

func wrapTransport(rt http.RoundTripper, spanName func(*http.Request) string, meter metric.MeterProvider) http.RoundTripper {
	if !exportEnabled.Load() {
		return rt
	}
	if rt == nil {
		rt = http.DefaultTransport
	}
	return otelhttp.NewTransport(rt,
		otelhttp.WithSpanNameFormatter(func(_ string, r *http.Request) string {
			return spanName(r)
		}),
		otelhttp.WithTracerProvider(redactingProvider{otel.GetTracerProvider()}),
		otelhttp.WithMeterProvider(meter),
	)
}

func operationName(r *http.Request) string {
	resource, named := apiResource(r.URL.Path)
	switch {
	case r.URL.Query().Get("watch") == "true":
		return "WATCH " + resource
	case r.Method == http.MethodGet && !named:
		return "LIST " + resource
	}
	return r.Method + " " + resource
}

func apiResource(path string) (resource string, named bool) {
	segs := strings.Split(strings.Trim(path, "/"), "/")
	switch {
	case segs[0] == "api" && len(segs) > 2:
		segs = segs[2:]
	case segs[0] == "apis" && len(segs) > 3:
		segs = segs[3:]
	default:
		return "other", true
	}
	if segs[0] == "namespaces" {
		if len(segs) < 3 {
			return segs[0], len(segs) == 2
		}
		segs = segs[2:]
	}
	resource = segs[0]
	if len(segs) > 2 {
		resource += "/" + segs[2]
	}
	return resource, len(segs) > 1
}

type redactingProvider struct{ trace.TracerProvider }

func (p redactingProvider) Tracer(name string, opts ...trace.TracerOption) trace.Tracer {
	return redactingTracer{p.TracerProvider.Tracer(name, opts...)}
}

type redactingTracer struct{ trace.Tracer }

func (t redactingTracer) Start(ctx context.Context, name string, opts ...trace.SpanStartOption) (context.Context, trace.Span) {
	ctx, span := t.Tracer.Start(ctx, name, opts...)
	return ctx, redactingSpan{span}
}

type redactingSpan struct{ trace.Span }

func (s redactingSpan) SetAttributes(kv ...attribute.KeyValue) {
	kept := make([]attribute.KeyValue, 0, len(kv))
	for _, a := range kv {
		if a.Key != "url.full" && a.Key != "http.url" && a.Key != "server.address" {
			kept = append(kept, a)
		}
	}
	s.Span.SetAttributes(kept...)
}

func (s redactingSpan) SetStatus(code codes.Code, _ string) {
	s.Span.SetStatus(code, "")
}
