import type { Engine } from "./types";

export function engineUrls(engine: Engine): string[] {
  return [...new Set([engine.base_url, ...(engine.aliases || [])])];
}

export function engineHost(engine: Engine): string {
  // Older installations can have invalid ports. Keep Settings accessible
  // so the operator can repair an address that the browser cannot parse.
  let preferred = engine.base_url;
  for (const address of engineUrls(engine)) {
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      continue;
    }
    if (address === engine.base_url) preferred = url.host;
    const hostname = url.hostname;
    if (hostname === "localhost" || hostname.includes(":")) continue;
    if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) continue;
    return url.host;
  }
  return preferred;
}

export function catalogHelp(error: string): string {
  if (error === "Catalog HTTP 401" || error === "Catalog HTTP 403")
    return "Check the provider credential and permission to list models.";
  if (error === "Catalog HTTP 404")
    return "Check the API base URL. For an OpenAI-compatible server, it usually ends in /v1.";
  return "Check the API address, port and server, then try again.";
}
