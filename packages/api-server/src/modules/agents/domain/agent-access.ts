/* UNIT_BOUNDARY_DESCRIPTION: whether a list of emails names the owner, by any email the owner is known by; an owner is never their own Agent's editor. */
export function namesOwner(
  editors: readonly string[],
  ownerEmails: readonly (string | null)[],
): boolean {
  return ownerEmails.some((email) => email !== null && editors.includes(email));
}
