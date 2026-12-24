import { AGENT_UNREACHABLE, type AgentUnreachableBody } from "api-server-api";
import {
  describeWakeFailure,
  isAgentStoppedError,
  isAgentWakeTimeoutError,
} from "../../../modules/agents/index.js";

// UNIT_BOUNDARY_DESCRIPTION: what a file proxy answers when the Agent could not be woken: that it is unreachable, and why when the platform knows.
export function unreachableAgentBody(err: unknown): AgentUnreachableBody {
  return {
    error: AGENT_UNREACHABLE,
    ...(isAgentWakeTimeoutError(err)
      ? { reason: err.failure.kind, message: describeWakeFailure(err.failure) }
      : {}),
    ...(isAgentStoppedError(err)
      ? { reason: "stopped", message: "the agent is stopped" }
      : {}),
  };
}
