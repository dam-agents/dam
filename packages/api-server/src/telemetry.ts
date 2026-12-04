import type { RequestHookFunction } from "@opentelemetry/instrumentation-undici";
import { isOtelEnabled } from "./telemetry-gate.js";

const redactTelegramBotToken: RequestHookFunction = (span, request) => {
  if (request.origin !== "https://api.telegram.org") return;
  const path = request.path.replace(/^(\/file)?\/bot[^/]+/, "$1/bot<redacted>");
  span.setAttribute("url.path", path.split("?", 1)[0]);
  span.setAttribute("url.full", `${request.origin}${path}`);
};

if (isOtelEnabled(process.env)) {
  const { register } = await import("node:module");
  const { createAddHookMessageChannel } = await import("import-in-the-middle");

  const { registerOptions, waitForAllMessagesAcknowledged } =
    createAddHookMessageChannel();
  register("import-in-the-middle/hook.mjs", import.meta.url, registerOptions);

  const [
    { NodeSDK },
    { resourceFromAttributes },
    metrics,
    { BatchLogRecordProcessor },
    { OTLPTraceExporter },
    { OTLPMetricExporter },
    { OTLPLogExporter },
    { HttpInstrumentation },
    { UndiciInstrumentation },
    { GrpcInstrumentation },
    { IORedisInstrumentation },
    { PinoInstrumentation },
    { PgInstrumentation },
    { RuntimeNodeInstrumentation },
    { withGaugeDeltaTemporality },
  ] = await Promise.all([
    import("@opentelemetry/sdk-node"),
    import("@opentelemetry/resources"),
    import("@opentelemetry/sdk-metrics"),
    import("@opentelemetry/sdk-logs"),
    import("@opentelemetry/exporter-trace-otlp-proto"),
    import("@opentelemetry/exporter-metrics-otlp-proto"),
    import("@opentelemetry/exporter-logs-otlp-proto"),
    import("@opentelemetry/instrumentation-http"),
    import("@opentelemetry/instrumentation-undici"),
    import("@opentelemetry/instrumentation-grpc"),
    import("@opentelemetry/instrumentation-ioredis"),
    import("@opentelemetry/instrumentation-pino"),
    import("@opentelemetry/instrumentation-pg"),
    import("@opentelemetry/instrumentation-runtime-node"),
    import("./telemetry-temporality.js"),
  ]);

  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      "service.version": process.env.PLATFORM_APP_VERSION ?? "0.0.0",
    }),
    traceExporter: new OTLPTraceExporter(),
    metricReaders: [
      new metrics.PeriodicExportingMetricReader({
        exporter: withGaugeDeltaTemporality(new OTLPMetricExporter(), metrics),
      }),
    ],
    logRecordProcessors: [
      new BatchLogRecordProcessor({ exporter: new OTLPLogExporter() }),
    ],
    instrumentations: [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: (req) => {
          const path = (req.url ?? "").split("?", 1)[0];
          return (
            path === "/api/health" ||
            path === "/api/health/mesh" ||
            path === "/api/ready"
          );
        },
      }),
      new UndiciInstrumentation({ requestHook: redactTelegramBotToken }),
      new GrpcInstrumentation(),
      new IORedisInstrumentation(),
      new PinoInstrumentation(),
      new PgInstrumentation(),
      new RuntimeNodeInstrumentation(),
    ],
  });
  sdk.start();

  (globalThis as Record<symbol, unknown>)[
    Symbol.for("platform.otel.shutdown")
  ] = () =>
    Promise.race([
      sdk.shutdown(),
      new Promise<void>((resolve) => setTimeout(resolve, 5_000).unref()),
    ]).catch(() => {});

  await waitForAllMessagesAcknowledged();
}
