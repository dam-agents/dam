/* UNIT_BOUNDARY_DESCRIPTION: signs the Session token for one Session reference of the Agent that asks, whose id the route names and the mesh vouches for; only the api-server holds the key. */
export interface SessionTokenIssuer {
  issue(agentId: string, ref: string): Promise<string>;
}
