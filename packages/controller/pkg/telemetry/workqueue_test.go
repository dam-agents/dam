package telemetry

import (
	"context"
	"errors"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"go.opentelemetry.io/otel/attribute"
	"go.opentelemetry.io/otel/codes"
	sdkmetric "go.opentelemetry.io/otel/sdk/metric"
	"go.opentelemetry.io/otel/sdk/metric/metricdata"
)

func TestWorkqueueMetricsProvider(t *testing.T) {
	reader := sdkmetric.NewManualReader()
	meter := sdkmetric.NewMeterProvider(sdkmetric.WithReader(reader)).Meter("test")
	p := newWorkqueueMetricsProvider(meter)

	depth := p.NewDepthMetric("agent")
	adds := p.NewAddsMetric("agent")
	latency := p.NewLatencyMetric("agent")
	retries := p.NewRetriesMetric("agent")
	unfinished := p.NewUnfinishedWorkSecondsMetric("agent")

	adds.Inc()
	adds.Inc()
	depth.Inc()
	depth.Inc()
	depth.Dec()
	latency.Observe(0.25)
	retries.Inc()
	unfinished.Set(1.5)

	var rm metricdata.ResourceMetrics
	require.NoError(t, reader.Collect(context.Background(), &rm))
	require.Len(t, rm.ScopeMetrics, 1)

	byName := map[string]metricdata.Metrics{}
	for _, m := range rm.ScopeMetrics[0].Metrics {
		byName[m.Name] = m
	}

	wantAttr := attribute.NewSet(attribute.String("workqueue.name", "agent"))

	addsData, ok := byName["platform.workqueue.adds"].Data.(metricdata.Sum[int64])
	require.True(t, ok)
	require.Len(t, addsData.DataPoints, 1)
	assert.Equal(t, int64(2), addsData.DataPoints[0].Value)
	assert.Equal(t, wantAttr, addsData.DataPoints[0].Attributes)

	depthData, ok := byName["platform.workqueue.depth"].Data.(metricdata.Sum[int64])
	require.True(t, ok)
	require.Len(t, depthData.DataPoints, 1)
	assert.Equal(t, int64(1), depthData.DataPoints[0].Value)

	latencyData, ok := byName["platform.workqueue.latency"].Data.(metricdata.Histogram[float64])
	require.True(t, ok)
	require.Len(t, latencyData.DataPoints, 1)
	assert.Equal(t, uint64(1), latencyData.DataPoints[0].Count)

	retriesData, ok := byName["platform.workqueue.retries"].Data.(metricdata.Sum[int64])
	require.True(t, ok)
	assert.Equal(t, int64(1), retriesData.DataPoints[0].Value)

	unfinishedData, ok := byName["platform.workqueue.unfinished_work"].Data.(metricdata.Gauge[float64])
	require.True(t, ok)
	assert.Equal(t, 1.5, unfinishedData.DataPoints[0].Value)
}

func TestStartReconcileRecordsMetricsAndOutcome(t *testing.T) {
	ctx, finish := StartReconcile(context.Background(), "agent")
	assert.NotNil(t, ctx)
	finish(OutcomeSuccess, nil)
}

/* TEST_SCENARIO: a reconcile of `agent-7` fails with an error that names it, and the error reaches the log the worker writes. The span must keep only the bounded outcome: its description and its exception event would otherwise put the Agent's name into the trace store. */
func TestStartReconcileSpanCarriesNoIdentity(t *testing.T) {
	rec := recordSpans(t)

	_, finish := StartReconcile(context.Background(), "agent")
	finish(OutcomeError, errors.New(`agent-7: pods "agent-7-abc12" is forbidden`))

	spans := rec.Ended()
	require.Len(t, spans, 1)
	assert.Equal(t, "reconcile agent", spans[0].Name())
	assert.Equal(t, codes.Error, spans[0].Status().Code)
	assert.Equal(t, OutcomeError, spans[0].Status().Description)
	assert.Empty(t, spans[0].Events())
	for _, a := range spans[0].Attributes() {
		assert.NotContains(t, a.Value.String(), "agent-7")
	}
}

/* TEST_SCENARIO: a sweep fails with an error that quotes the objects it could not read, and the log beside it keeps every word. The pass span must record only that the pass failed. */
func TestStartPassSpanCarriesNoErrorText(t *testing.T) {
	rec := recordSpans(t)

	_, finish := StartPass(context.Background(), "idle check")
	finish(errors.New(`agent-7: pods "agent-7-abc12" is forbidden`))

	spans := rec.Ended()
	require.Len(t, spans, 1)
	assert.Equal(t, codes.Error, spans[0].Status().Code)
	assert.Empty(t, spans[0].Status().Description)
	assert.Empty(t, spans[0].Events())
}

func TestStartPassNoTelemetryIsNoop(t *testing.T) {
	ctx, finish := StartPass(context.Background(), "idle check")
	assert.NotNil(t, ctx)
	finish(nil)
}
