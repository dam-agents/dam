import { BOB_HOST } from "api-server-api";
import { getLogger } from "../../../core/logger.js";
import { outboundFetch } from "./outbound-fetch.js";
import {
  bobBalance,
  bobProfileSchema,
  liteLlmBalance,
  liteLlmKeyInfoSchema,
  type ProviderBalanceSource,
} from "../domain/provider-balance.js";

const LOOKUP_TIMEOUT_MS = 10_000;

function get(url: string, headers: Record<string, string>): Promise<Response> {
  return outboundFetch(url, {
    signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    headers,
  });
}

function refused(url: string, res: Response): boolean {
  if (res.status !== 401 && res.status !== 403) return false;
  getLogger().info(
    { url, status: res.status },
    "provider balance: the credential may not read its balance",
  );
  return true;
}

async function json(url: string, res: Response): Promise<unknown> {
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`GET ${url} failed: ${res.status}`);
  }
  const parsed = await res.json().catch(() => null);
  if (parsed === null) throw new Error(`GET ${url} returned invalid JSON`);
  return parsed;
}

export function createProviderBalanceSource(): ProviderBalanceSource {
  return {
    async lookup(query, credential) {
      if (query.kind === "litellm") {
        const url = `https://${query.host}/key/info`;
        const res = await get(url, { Authorization: `Bearer ${credential}` });
        if (refused(url, res)) return null;
        const parsed = liteLlmKeyInfoSchema.safeParse(await json(url, res));
        if (!parsed.success) {
          throw new Error(`GET ${url} returned an invalid response`);
        }
        return liteLlmBalance(parsed.data);
      }
      const url = `https://${BOB_HOST}/admin/v1/profile`;
      const res = await get(url, { Authorization: `Apikey ${credential}` });
      if (refused(url, res)) return null;
      const parsed = bobProfileSchema.safeParse(await json(url, res));
      if (!parsed.success) {
        throw new Error(`GET ${url} returned an invalid response`);
      }
      const balance = bobBalance(parsed.data, query.pins);
      if (!balance) throw new Error("Bob profile has no matching team");
      return balance;
    },
  };
}
