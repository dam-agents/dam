/** UNIT_BOUNDARY_DESCRIPTION: the confirm every way of clearing an Agent's browser data asks first — the panel, the Browser Card and the Agent's settings. */
export const CLEAR_DATA_CONFIRM = {
  message:
    "Sign-ins, cookies and site data stored in this agent's browser are deleted.",
  title: "Clear browser data?",
  options: { kind: "destructive", confirmLabel: "Clear data" },
} as const;
