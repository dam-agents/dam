import type { ToolApprovalReports } from "./modules/approvals/harness.js";
import type { RuntimeDeliveryService } from "./modules/runtime/types.js";
import type { SessionDirectoryService } from "./modules/session-directory/types.js";
import type { SpendCallCostReader } from "./modules/spend/harness.js";

export interface HarnessContext {
  agentId: string;
  runtimeDelivery: RuntimeDeliveryService;
  sessionDirectory: SessionDirectoryService;
  toolApprovals: ToolApprovalReports;
  spendCalls: SpendCallCostReader;
}
