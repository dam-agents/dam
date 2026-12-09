import { ownerOnly, type Giver } from "../../core/giving.js";

/* UNIT_BOUNDARY_DESCRIPTION: the owner, signed in, acting on Agents that have no parent: the caller for whom every write only the owner makes is allowed. Tests that are not about giving build their services as this caller, with the real check. */
export const signedInOwner = (
  id = "owner-sub",
): {
  giver: Giver;
  signedIn: true;
} => ({
  giver: { by: { kind: "user", id }, parentOf: async () => null },
  signedIn: true,
});

export const ownerOnlyForSignedInOwner = (id = "owner-sub") => {
  const { giver, signedIn } = signedInOwner(id);
  return ownerOnly(giver, signedIn);
};

/* UNIT_BOUNDARY_DESCRIPTION: a copy port for a service whose test copies no host; a call fails the test. */
export const noHostCopy = async (): Promise<never> => {
  throw new Error("this test copies no host");
};
