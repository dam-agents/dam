package telemetry

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	sdktrace "go.opentelemetry.io/otel/sdk/trace"
	"go.opentelemetry.io/otel/sdk/trace/tracetest"
	"go.opentelemetry.io/otel/trace"
)

func spanContext(t *testing.T) (context.Context, trace.SpanContext) {
	t.Helper()
	tp := sdktrace.NewTracerProvider(sdktrace.WithSpanProcessor(tracetest.NewSpanRecorder()))
	t.Cleanup(func() { _ = tp.Shutdown(context.Background()) })
	ctx, span := tp.Tracer("test").Start(context.Background(), "test-span")
	t.Cleanup(func() { span.End() })
	return ctx, span.SpanContext()
}

func TestNewHandlerDisabledIsPlainJSON(t *testing.T) {
	h := NewHandler(slog.LevelInfo, false)
	_, isJSON := h.(*slog.JSONHandler)
	assert.True(t, isJSON, "disabled handler must be the plain JSON handler")
	assert.False(t, h.Enabled(context.Background(), slog.LevelDebug))
	assert.True(t, h.Enabled(context.Background(), slog.LevelInfo))
}

func TestTraceContextHandlerStampsIDsInsideSpan(t *testing.T) {
	var buf bytes.Buffer
	h := traceContextHandler{inner: slog.NewJSONHandler(&buf, nil)}
	logger := slog.New(h)

	ctx, sc := spanContext(t)
	logger.InfoContext(ctx, "inside span")

	var line map[string]any
	require.NoError(t, json.Unmarshal(buf.Bytes(), &line))
	assert.Equal(t, sc.TraceID().String(), line["trace_id"])
	assert.Equal(t, sc.SpanID().String(), line["span_id"])
}

func TestTraceContextHandlerPlainOutsideSpan(t *testing.T) {
	var buf bytes.Buffer
	h := traceContextHandler{inner: slog.NewJSONHandler(&buf, nil)}
	slog.New(h).Info("outside span")

	var line map[string]any
	require.NoError(t, json.Unmarshal(buf.Bytes(), &line))
	assert.NotContains(t, line, "trace_id")
	assert.NotContains(t, line, "span_id")
}

func TestLeveledHandlerGates(t *testing.T) {
	h := leveledHandler{min: slog.LevelInfo, inner: slog.NewJSONHandler(io.Discard, &slog.HandlerOptions{Level: slog.LevelDebug})}
	assert.False(t, h.Enabled(context.Background(), slog.LevelDebug))
	assert.True(t, h.Enabled(context.Background(), slog.LevelInfo))
}

func TestEnabledStderrChildMatchesPlainOutput(t *testing.T) {
	var plain, wrapped bytes.Buffer
	opts := &slog.HandlerOptions{Level: slog.LevelInfo}

	slog.New(slog.NewJSONHandler(&plain, opts)).Info("hello", "k", "v")
	slog.New(traceContextHandler{inner: slog.NewJSONHandler(&wrapped, opts)}).Info("hello", "k", "v")

	stripTime := func(b []byte) map[string]any {
		var m map[string]any
		require.NoError(t, json.Unmarshal(b, &m))
		delete(m, "time")
		return m
	}
	assert.Equal(t, stripTime(plain.Bytes()), stripTime(wrapped.Bytes()))
}
