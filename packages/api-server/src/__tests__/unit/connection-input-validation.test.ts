// TEST_OVERVIEW: a connection's host and header name are rendered into the agent's Envoy gateway, and its value format decides what the gateway injects. The create schema must refuse every input Envoy rejects or that would inject without the secret.
import {
  connectionCreateInputSchema,
  connectionDiscoverMcpInputSchema,
} from "api-server-api";
import { describe, expect, it } from "vitest";

const header = {
  templateId: "custom-header",
  name: "my-api",
  authKind: "header" as const,
  host: "api.example.com",
  headerName: "X-Api-Key",
  value: "secret",
};

const mcp = {
  templateId: "custom-mcp-none",
  name: "my-mcp",
  authKind: "none" as const,
  url: "https://mcp.example.com/mcp",
};

const issues = (input: unknown): string[] => {
  const result = connectionCreateInputSchema.safeParse(input);
  return result.success ? [] : result.error.issues.map((i) => i.message);
};

describe("connectionCreateInputSchema gateway-bound fields", () => {
  it.each([
    "api.example.com",
    "*.example.com",
    "https://api.my-cluster.example:6443",
    "api.my-cluster.example:6443",
    "10.0.0.1",
  ])("accepts host %s", (host) => {
    expect(issues({ ...header, host })).toEqual([]);
  });

  it.each([
    "*",
    "exa mple.com",
    "foo*.example.com",
    "*example.com",
    "https://*",
    "https://user:secret-pass@api.example.com",
    "user:secret-pass@api.example.com",
  ])("refuses host %s", (host) => {
    const errs = issues({ ...header, host });
    expect(errs).toEqual([
      expect.stringMatching(/host must be a DNS hostname/),
    ]);
    expect(errs.join(" ")).not.toContain("secret-pass");
  });

  it.each(["Bad Header:", "X Bad:Hdr", ":authority", "X-Key\r\n"])(
    "refuses header name %j",
    (headerName) => {
      expect(issues({ ...header, headerName })).toEqual([
        expect.stringMatching(/header name must be/),
      ]);
      expect(issues({ ...mcp, headerName, value: "v" })).toEqual([
        expect.stringMatching(/header name must be/),
      ]);
    },
  );

  it("accepts an RFC 7230 token header name", () => {
    expect(issues({ ...header, headerName: "X-Api_Key.v2" })).toEqual([]);
  });

  it("refuses a value format without {value}", () => {
    expect(issues({ ...header, valueFormat: "Bearer" })).toEqual([
      expect.stringMatching(/must contain \{value\}/),
    ]);
    expect(issues({ ...header, valueFormat: "Bearer {value}" })).toEqual([]);
  });

  it("refuses an MCP URL whose host is a bare wildcard", () => {
    expect(issues({ ...mcp, url: "https://*/mcp" })).toEqual([
      expect.stringMatching(/URL host must be a DNS hostname/),
    ]);
    expect(issues(mcp)).toEqual([]);
  });

  // TEST_SCENARIO: an MCP URL with embedded user info is refused at the input schema for create (both auth kinds) and discovery, and the error never echoes the credential.
  it.each([
    "https://user:secret-pass@mcp.example.com/mcp",
    "https://only-user@mcp.example.com/mcp",
    "https://:only-pass@mcp.example.com/mcp",
  ])("refuses an MCP URL carrying embedded credentials: %s", (url) => {
    const oauthMcp = {
      templateId: "custom-mcp-oauth",
      name: "my-mcp",
      authKind: "oauth" as const,
      url,
    };
    for (const input of [{ ...mcp, url }, oauthMcp]) {
      const errs = issues(input);
      expect(errs).toEqual([expect.stringMatching(/embedded credentials/i)]);
      expect(errs.join(" ")).not.toContain("secret-pass");
      expect(errs.join(" ")).not.toContain("only-user");
      expect(errs.join(" ")).not.toContain("only-pass");
    }
    const discover = connectionDiscoverMcpInputSchema.safeParse({ url });
    expect(discover.success).toBe(false);
    if (!discover.success) {
      const msg = discover.error.issues.map((i) => i.message).join(" ");
      expect(msg).toMatch(/embedded credentials/i);
      expect(msg).not.toContain("secret-pass");
      expect(msg).not.toContain("only-user");
      expect(msg).not.toContain("only-pass");
    }
  });

  it("applies the same checks to client-credentials connections", () => {
    const cc = {
      templateId: "custom-client-credentials",
      name: "my-cc",
      authKind: "client-credentials" as const,
    };
    expect(issues({ ...cc, host: "*" })).toHaveLength(1);
    expect(issues({ ...cc, headerName: "Bad Header:" })).toHaveLength(1);
    expect(issues({ ...cc, valueFormat: "Bearer" })).toHaveLength(1);
    const ccIssuerErrs = issues({
      ...cc,
      issuerUrl: "https://user:secret-issuer@auth.example.com",
    });
    expect(ccIssuerErrs).toEqual([
      expect.stringMatching(/embedded credentials/i),
    ]);
    expect(ccIssuerErrs.join(" ")).not.toContain("secret-issuer");
  });
});
