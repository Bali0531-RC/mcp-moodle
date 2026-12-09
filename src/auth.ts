import { createHash, randomBytes } from "node:crypto";

/** Custom URL scheme used by the official Moodle mobile app. Moodle only issues tokens for `moodle_mobile_app`. */
export const URL_SCHEME = "moodlemobile";
export const SERVICE = "moodle_mobile_app";

export function newPassport(): string {
  return randomBytes(16).toString("hex");
}

/**
 * URL to open in a browser. Works for SSO sites (Entra, CAS, SAML…) when the admin
 * set "Type of login" to "via a browser window" (tool_mobile `typeoflogin` = 3) or "via the app".
 */
export function buildLaunchUrl(siteUrl: string, passport: string): string {
  const u = new URL(`${siteUrl}/admin/tool/mobile/launch.php`);
  u.searchParams.set("service", SERVICE);
  u.searchParams.set("passport", passport);
  u.searchParams.set("urlscheme", URL_SCHEME);
  return u.toString();
}

export interface LaunchResult {
  token: string;
  /** True when the site-id hash in the callback matches md5(siteUrl + passport). */
  siteIdMatches: boolean;
}

/**
 * Parses what the browser tried to open after login: `moodlemobile://token=<base64>`,
 * where base64 decodes to `siteid:::token[:::privatetoken]`.
 */
export function parseLaunchCallback(callback: string, siteUrl: string, passport: string): LaunchResult {
  let raw = callback.trim().replace(/^["']|["']$/g, "");
  const idx = raw.indexOf("token=");
  if (idx !== -1) {
    raw = raw.slice(idx + "token=".length);
  } else if (!/^[A-Za-z0-9+/=%]{40,}$/.test(raw)) {
    throw new Error("No token found. Paste the moodlemobile://token=… link (or just the part after `token=`).");
  }
  raw = decodeURIComponent(raw.split(/[&#\s]/)[0] ?? "");
  const decoded = Buffer.from(raw, "base64").toString("utf8");
  const parts = decoded.split(":::");
  const [siteId, token] = parts;
  if (!siteId || !token || !/^[0-9a-zA-Z]{20,}$/.test(token)) {
    throw new Error("Could not decode a token from the pasted link.");
  }
  const expected = createHash("md5").update(siteUrl + passport).digest("hex");
  return { token, siteIdMatches: siteId === expected };
}

/**
 * Finds the `moodlemobile://token=…` redirect inside a browser HAR export (DevTools → Network → Save all as HAR).
 * Browsers cannot open the custom scheme, so the address bar never shows it, but the 302 `Location` header is recorded.
 */
export function extractCallbackFromHar(harText: string): string {
  let har: { log?: { entries?: { response?: { redirectURL?: string; headers?: { name: string; value: string }[] } }[] } };
  try {
    har = JSON.parse(harText);
  } catch {
    throw new Error("That file is not valid JSON/HAR.");
  }
  for (const e of har.log?.entries ?? []) {
    const loc =
      e.response?.headers?.find((h) => h.name.toLowerCase() === "location")?.value ?? e.response?.redirectURL ?? "";
    if (loc.toLowerCase().startsWith(`${URL_SCHEME}://`)) return loc;
  }
  throw new Error(`No ${URL_SCHEME}:// redirect found in the HAR. Capture it with the Network tab open before logging in.`);
}
