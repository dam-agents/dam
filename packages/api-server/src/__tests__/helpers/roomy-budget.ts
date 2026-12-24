import {
  createTransferBudget,
  type TransferBudget,
  type TransferBudgetOptions,
} from "../../core/transfer-budget.js";

export function roomyBudget(
  over: Partial<TransferBudgetOptions> = {},
): TransferBudget {
  return createTransferBudget({
    bytesPerSecond: 1024 ** 3,
    maxConcurrent: 4,
    maxPerHolder: 4,
    waitMs: 500,
    ...over,
  });
}
