import net from "node:net";

export interface AppsRelayTarget {
  port: number;
  gateway: { host: string; port: number };
}

/* UNIT_BOUNDARY_DESCRIPTION: what the machine's environment says about the Apps relay: the port to listen on, and the gateway every connection goes to, read from the proxy address the machine already has. Null where the platform names no port, which is every install whose App addresses already leave the machine through the gateway. */
export function appsRelayTarget(env: {
  PLATFORM_APPS_RELAY_PORT?: string | undefined;
  HTTP_PROXY?: string | undefined;
}): AppsRelayTarget | null {
  const port = Number(env.PLATFORM_APPS_RELAY_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  if (!env.HTTP_PROXY || !URL.canParse(env.HTTP_PROXY)) return null;
  const gateway = new URL(env.HTTP_PROXY);
  const gatewayPort = Number(gateway.port || 80);
  if (!gateway.hostname) return null;
  return { port, gateway: { host: gateway.hostname, port: gatewayPort } };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The way an Agent reaches its own Apps where
 * their addresses are under `.localhost`, as on a local install and in an
 * install inside an App. Such a name means the machine that asks, so a tool
 * or the browser there connects to this machine's own loopback, on the port
 * the addresses carry, and would never reach the gateway that holds the route
 * to the App gate and the Agent's key. The relay listens on that port of the
 * loopback alone and hands every connection to the gateway as it is; the
 * gateway reads the request's host, sends an App address on with the key and
 * refuses any other. It carries bytes and decides nothing.
 */
export function startAppsRelay(
  target: AppsRelayTarget,
  onError: (error: Error) => void,
): net.Server {
  const server = net.createServer((client) => {
    const upstream = net.connect(target.gateway.port, target.gateway.host);
    const end = () => {
      client.destroy();
      upstream.destroy();
    };
    client.on("error", end);
    upstream.on("error", end);
    client.pipe(upstream);
    upstream.pipe(client);
  });
  server.on("error", onError);
  server.listen(target.port, "127.0.0.1");
  return server;
}
