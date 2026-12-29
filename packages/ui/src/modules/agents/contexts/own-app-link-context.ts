import { createContext, useContext } from "react";

/* UNIT_BOUNDARY_DESCRIPTION: the way a link that an Agent wrote opens when it names one of that Agent's own Apps that are shown in its browser panel alone. The opener answers whether it took the link; a place that provides none takes no link, and the link then opens as any other does. */
export type OwnAppLinkOpener = (address: string) => boolean;

export const OwnAppLinkContext = createContext<OwnAppLinkOpener>(() => false);

export function useOwnAppLink(): OwnAppLinkOpener {
  return useContext(OwnAppLinkContext);
}
