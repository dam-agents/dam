// TEST_OVERVIEW: Where App addresses are under `.localhost`, an Agent's machine relays their port on its own loopback to its gateway, so the Agent's tools and browser reach its Apps. The relay runs only where the platform names a port, and carries a request to the gateway unchanged.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";

import { appsRelayTarget, startAppsRelay } from "../../modules/apps-relay.js";

const closers: (() => void)[] = [];
afterEach(() => {
  for (const close of closers.splice(0)) close();
});

describe("the Apps relay", () => {
  // TEST_SCENARIO: a real deployment names no port, so nothing listens there; a port with no gateway to send to, or one that is no port, starts nothing either.
  it("is off unless the platform names a port and the machine has a gateway", () => {
    expect(appsRelayTarget({ HTTP_PROXY: "http://10.0.0.1:10000" })).toBeNull();
    expect(appsRelayTarget({ PLATFORM_APPS_RELAY_PORT: "4444" })).toBeNull();
    expect(
      appsRelayTarget({
        PLATFORM_APPS_RELAY_PORT: "0",
        HTTP_PROXY: "http://10.0.0.1:10000",
      }),
    ).toBeNull();
    expect(
      appsRelayTarget({
        PLATFORM_APPS_RELAY_PORT: "4444",
        HTTP_PROXY: "http://10.0.0.1:10000",
      }),
    ).toEqual({ port: 4444, gateway: { host: "10.0.0.1", port: 10000 } });
  });

  // TEST_SCENARIO: a tool asks for an App at its `.localhost` address, which lands on the machine's own loopback. The gateway gets the same request, host and path included, since it routes by the host, and its answer comes back.
  it("hands a request to the gateway as it is", async () => {
    const seen: string[] = [];
    const gateway = http.createServer((req, res) => {
      seen.push(`${req.method} ${req.url} host=${req.headers.host}`);
      res.end("from the gate");
    });
    await new Promise<void>((r) => gateway.listen(0, "127.0.0.1", r));
    closers.push(() => gateway.close());
    const relay = startAppsRelay(
      {
        port: 0,
        gateway: {
          host: "127.0.0.1",
          port: (gateway.address() as AddressInfo).port,
        },
      },
      (error) => {
        throw error;
      },
    );
    await new Promise<void>((r) => relay.once("listening", r));
    closers.push(() => relay.close());
    const port = (relay.address() as AddressInfo).port;

    const body = await new Promise<string>((resolve, reject) => {
      http
        .get(
          {
            host: "127.0.0.1",
            port,
            path: "/board?tab=2",
            headers: { host: "web-demo.env.localhost:4444" },
            agent: false,
          },
          (res) => {
            let text = "";
            res.on("data", (d: Buffer) => (text += d.toString()));
            res.on("end", () => resolve(text));
          },
        )
        .on("error", reject);
    });
    expect(body).toBe("from the gate");
    expect(seen).toEqual(["GET /board?tab=2 host=web-demo.env.localhost:4444"]);
  });
});
