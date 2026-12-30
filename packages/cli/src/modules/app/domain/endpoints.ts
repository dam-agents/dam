import {
  environmentEndpointNameSchema,
  environmentReadyPathSchema,
  RESERVED_ENVIRONMENT_PORTS,
  reservedPortMessage,
  type EnvironmentEndpoint,
} from "api-server-api";

type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

/**
 * UNIT_BOUNDARY_DESCRIPTION: reads one `--endpoint` as `name:port`, or
 * `name:port:/path` with the path that answers once the App is ready, such as
 * `app:3000:/healthz`. The name and path follow the same rules the server
 * holds, so a wrong one is refused before any call.
 */
export function parseEndpoint(value: string): Parsed<EnvironmentEndpoint> {
  const match = /^([^:]+):(\d+)(?::(\/.*))?$/.exec(value.trim());
  if (!match)
    return {
      ok: false,
      message: `--endpoint: ${value} is not name:port or name:port:/ready-path, such as app:3000 or app:3000:/healthz`,
    };
  const [, name, portText, ready] = match;
  const named = environmentEndpointNameSchema.safeParse(name);
  if (!named.success)
    return {
      ok: false,
      message: `--endpoint: ${name}: lowercase letters and digits, at most 12, starting with a letter`,
    };
  const port = Number(portText);
  if (port < 1 || port > 65535)
    return { ok: false, message: `--endpoint: ${portText} is not a port` };
  if (RESERVED_ENVIRONMENT_PORTS.includes(port))
    return { ok: false, message: `--endpoint: ${reservedPortMessage(port)}` };
  if (ready === undefined)
    return { ok: true, value: { name: named.data, port } };
  const path = environmentReadyPathSchema.safeParse(ready);
  if (!path.success)
    return {
      ok: false,
      message: `--endpoint: ${ready}: a path starting with /, of printable characters and no spaces`,
    };
  return { ok: true, value: { name: named.data, port, ready: path.data } };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: reads one `--ready` as `endpoint=/path`, or
 * `endpoint=` with no path to remove the one it has, so the endpoint is ready
 * once its port answers.
 */
export function parseReady(value: string): Parsed<[string, string | null]> {
  const at = value.indexOf("=");
  if (at <= 0)
    return {
      ok: false,
      message: `--ready: ${value} is not endpoint=/path, or endpoint= to remove the path`,
    };
  const name = value.slice(0, at).trim();
  const path = value.slice(at + 1).trim();
  if (path === "") return { ok: true, value: [name, null] };
  const parsed = environmentReadyPathSchema.safeParse(path);
  if (!parsed.success)
    return {
      ok: false,
      message: `--ready: ${path}: a path starting with /, of printable characters and no spaces`,
    };
  return { ok: true, value: [name, parsed.data] };
}
