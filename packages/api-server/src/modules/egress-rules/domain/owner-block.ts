import { mayMatchOneRequest, ranksBefore } from "./gate-order.js";

interface BlockRule {
  host: string;
  port?: number;
  method: string;
  pathPattern: string;
}

const portOf = (port: number | undefined): readonly number[] =>
  port === undefined ? [443, 80] : [port];

// UNIT_BOUNDARY_DESCRIPTION: whether an allow rule the platform writes for someone else would undo a block the owner set, which a block being the owner's alone forbids: a driver's allow on its open child under the owner's block on the child, or a Connection's allow under the owner's own deny on the agent. It would when both name the same host pattern, a port both speak for, and a method and paths both may match, and the gate does not rank the block first: a host-wide block is beaten by any allow for a named method or path, and a tie is read as beaten. A block of a wildcard (`*` or `*.example.com`, written by hand) stops only an allow of that wildcard: the gate ranks a named host before it, so the block says "not any host", and whether the driver may give the named host is the reach check's to decide.
export function allowBeatsBlock(allow: BlockRule, block: BlockRule): boolean {
  if (allow.host.trim().toLowerCase() !== block.host.trim().toLowerCase())
    return false;
  if (!portOf(allow.port).some((p) => portOf(block.port).includes(p)))
    return false;
  if (!mayMatchOneRequest(allow, block)) return false;
  return !ranksBefore(block, allow);
}
