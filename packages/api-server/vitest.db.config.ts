import { defineConfig } from "vitest/config";

// UNIT_BOUNDARY_DESCRIPTION: The suites against a real PostgreSQL, each in a database of its own on the server TEST_DATABASE_SERVER_URL names, copied from a template the global setup migrates once. Files run one at a time, because control-grants creates and drops platform_controller, a role of the whole server. The one exception to the server URL is the controller's own check, which runs control-grants alone against its database through CONTROL_GRANTS_DATABASE_URL.
if (
  !process.env.TEST_DATABASE_SERVER_URL &&
  !process.env.CONTROL_GRANTS_DATABASE_URL
) {
  throw new Error(
    "TEST_DATABASE_SERVER_URL must name a disposable PostgreSQL server as a superuser, e.g. postgresql://postgres@localhost:5432",
  );
}

export default defineConfig({
  test: {
    name: "db",
    include: ["src/__tests__/db/**/*.test.ts"],
    globalSetup: ["src/__tests__/db/template-database.ts"],
    setupFiles: ["src/install-temporal.ts"],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
