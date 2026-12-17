const sendsInFlight = new Set<string>();

/* UNIT_BOUNDARY_DESCRIPTION: a send this tab still carries, from its click until its turn's answer, so a load that finds its record still sending leaves it alone: only a record left from before a reload is sent again. The chat and a follower of another Session share it, because both send under the same Send Records. */
export function sendInFlight(promptId: string): boolean {
  return sendsInFlight.has(promptId);
}

export function beginSendInFlight(promptId: string): void {
  sendsInFlight.add(promptId);
}

export function endSendInFlight(promptId: string): void {
  sendsInFlight.delete(promptId);
}
