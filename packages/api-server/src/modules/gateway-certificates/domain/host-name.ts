const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const CLUSTER_SUFFIXES = ["svc", "cluster.local", "localhost"];

// UNIT_BOUNDARY_DESCRIPTION: the host name a gateway certificate may carry, or null. The name comes from the agent, as the server name of a TLS handshake, so only a plain public-style DNS name passes: lowercase letters, digits and hyphens in at least two labels, within the DNS length limits, with a last label that is not a number, so no IP address and no wildcard. A name of the cluster's own (`svc`, `cluster.local`, `localhost`) never passes, so no certificate can stand for a platform service.
export function certifiableHostName(name: string): string | null {
  if (name.length === 0 || name.length > 253) return null;
  const labels = name.split(".");
  if (labels.length < 2 || !labels.every((label) => LABEL.test(label)))
    return null;
  if (/^\d+$/.test(labels[labels.length - 1]!)) return null;
  if (
    CLUSTER_SUFFIXES.some(
      (suffix) => name === suffix || name.endsWith(`.${suffix}`),
    )
  )
    return null;
  return name;
}
