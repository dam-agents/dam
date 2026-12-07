import { harnessT } from "./harness-trpc.js";
import { approvalsHarnessRouter } from "./modules/approvals/harness-router.js";
import { kbPublishHarnessRouter } from "./modules/kb-publish/harness-router.js";
import { harnessRuntimeRouter } from "./modules/runtime/harness-router.js";
import { harnessSessionDirectoryRouter } from "./modules/session-directory/harness-router.js";
import { harnessSessionTokensRouter } from "./modules/session-tokens/harness-router.js";
import { spendHarnessRouter } from "./modules/spend/harness-router.js";

export const harnessRouter = harnessT.router({
  approvals: approvalsHarnessRouter,
  kbPublish: kbPublishHarnessRouter,
  runtime: harnessRuntimeRouter,
  sessionDirectory: harnessSessionDirectoryRouter,
  sessionTokens: harnessSessionTokensRouter,
  spend: spendHarnessRouter,
});

export type HarnessRouter = typeof harnessRouter;
