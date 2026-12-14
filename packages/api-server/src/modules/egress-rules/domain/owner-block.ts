import {
  coversEveryRequestOf,
  mayMatchOneRequest,
  ranksBefore,
} from "./gate-order.js";

interface BlockRule {
  host: string;
  port?: number;
  method: string;
  pathPattern: string;
  verdict?: string;
}

const portOf = (port: number | undefined): readonly number[] =>
  port === undefined ? [443, 80] : [port];

// UNIT_BOUNDARY_DESCRIPTION: whether an allow rule would undo a deny rule of the same Agent if both stood. It would when both name the same host pattern, a port both speak for, and a method and paths both may match, and the gate does not rank the deny first: a host-wide deny is beaten by any allow for a named method or path, a tie goes to the deny, and a deny that speaks for every request of the allow stops it too, provided the two speak for the same ports. A deny of a wildcard (`*` or `*.example.com`, written by hand) stops only an allow of that wildcard: the gate ranks a named host before it, so the deny says "not any host".
export function allowBeatsBlock(allow: BlockRule, block: BlockRule): boolean {
  if (allow.host.trim().toLowerCase() !== block.host.trim().toLowerCase())
    return false;
  if (!portOf(allow.port).some((p) => portOf(block.port).includes(p)))
    return false;
  if (!mayMatchOneRequest(allow, block)) return false;
  return (
    !ranksBefore(block, allow) ||
    (allow.port === block.port && coversEveryRequestOf(block, allow))
  );
}
