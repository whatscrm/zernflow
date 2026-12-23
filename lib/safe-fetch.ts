import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

/** Loopback, private, link-local (cloud metadata) and other non-public ranges. */
export function isPrivateAddress(address: string): boolean {
  const ip = address.toLowerCase().replace(/^\[|\]$/g, "");
  if (isIP(ip) === 6) {
    const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateAddress(mapped[1]);
    // Anything outside global unicast (2000::/3), plus v4-in-v6 transition ranges
    return !/^[23]/.test(ip) || /^(2001:0?0?0?0?:|2002:)/.test(ip);
  }
  const [a, b] = ip.split(".").map(Number);
  return (
    a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || b === 0)) ||
    (a === 198 && (b === 18 || b === 19))
  );
}

async function assertPublic(url: URL) {
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Only http and https URLs are allowed");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
  if (addresses.length === 0 || addresses.some(isPrivateAddress)) {
    throw new Error(`${host} is not a public address`);
  }
}

/**
 * fetch for URLs written by workspace members: public hosts only (checked again
 * on every redirect), with a time limit and a cap on the response size.
 */
export async function safeFetch(
  rawUrl: string,
  init: RequestInit = {},
  { timeoutMs = 10_000, maxBytes = 1_000_000 } = {}
): Promise<{ status: number; body: string }> {
  const signal = AbortSignal.timeout(timeoutMs);
  let url = new URL(rawUrl);
  let request = init;
  for (let hop = 0; hop < 4; hop++) {
    await assertPublic(url);
    const response = await fetch(url, { ...request, signal, redirect: "manual" });
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      const next = new URL(location, url);
      // Never carry a flow's secret headers to another site
      if (next.origin !== url.origin) request = { ...request, headers: undefined };
      if (response.status === 303) request = { ...request, method: "GET", body: undefined };
      url = next;
      continue;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = response.body?.getReader();
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error("The response is too large");
      }
      chunks.push(value);
    }
    return { status: response.status, body: Buffer.concat(chunks).toString("utf8") };
  }
  throw new Error("Too many redirects");
}
