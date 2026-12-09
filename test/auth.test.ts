import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildLaunchUrl, extractCallbackFromHar, parseLaunchCallback } from "../src/auth.js";
import { normalizeSiteUrl } from "../src/config.js";

const site = "https://moodle.example.edu";
const passport = "abc123";
const siteId = createHash("md5").update(site + passport).digest("hex");
const token = "0123456789abcdef0123456789abcdef";
const b64 = (s: string) => Buffer.from(s).toString("base64");

describe("auth", () => {
  it("builds the launch URL", () => {
    const u = new URL(buildLaunchUrl(site, passport));
    expect(u.pathname).toBe("/admin/tool/mobile/launch.php");
    expect(u.searchParams.get("service")).toBe("moodle_mobile_app");
    expect(u.searchParams.get("passport")).toBe(passport);
    expect(u.searchParams.get("urlscheme")).toBe("moodlemobile");
  });

  it("parses the callback and verifies the site id", () => {
    const r = parseLaunchCallback(`moodlemobile://token=${b64(`${siteId}:::${token}`)}`, site, passport);
    expect(r).toEqual({ token, siteIdMatches: true });
  });

  it("handles a private token, URL-encoding and surrounding whitespace", () => {
    const cb = `  moodlemobile://token=${encodeURIComponent(b64(`${siteId}:::${token}:::priv`))}\n`;
    expect(parseLaunchCallback(cb, site, passport).token).toBe(token);
  });

  it("flags a site-id mismatch without failing", () => {
    const r = parseLaunchCallback(`moodlemobile://token=${b64(`other:::${token}`)}`, site, passport);
    expect(r.siteIdMatches).toBe(false);
  });

  it("accepts a whole Location header line and a bare base64 token", () => {
    const enc = b64(`${siteId}:::${token}`);
    expect(parseLaunchCallback(`Location: moodlemobile://token=${enc}`, site, passport).token).toBe(token);
    expect(parseLaunchCallback(enc, site, passport).token).toBe(token);
    expect(parseLaunchCallback(`"${enc}"`, site, passport).siteIdMatches).toBe(true);
  });

  it("extracts the redirect from a HAR export", () => {
    const loc = `moodlemobile://token=${b64(`${siteId}:::${token}`)}`;
    const har = JSON.stringify({ log: { entries: [{ response: { headers: [] } }, { response: { headers: [{ name: "Location", value: loc }] } }] } });
    expect(extractCallbackFromHar(har)).toBe(loc);
    const viaRedirectUrl = JSON.stringify({ log: { entries: [{ response: { headers: [], redirectURL: loc } }] } });
    expect(extractCallbackFromHar(viaRedirectUrl)).toBe(loc);
    expect(() => extractCallbackFromHar(JSON.stringify({ log: { entries: [] } }))).toThrow(/No moodlemobile/);
    expect(() => extractCallbackFromHar("nope")).toThrow();
  });

  it("rejects garbage", () => {
    expect(() => parseLaunchCallback("https://example.com", site, passport)).toThrow();
    expect(() => parseLaunchCallback("moodlemobile://token=%%%", site, passport)).toThrow();
  });
});

describe("normalizeSiteUrl", () => {
  it("strips trailing slashes and requires https", () => {
    expect(normalizeSiteUrl("https://moodle.example.edu/")).toBe("https://moodle.example.edu");
    expect(normalizeSiteUrl("https://x.edu/moodle/")).toBe("https://x.edu/moodle");
    expect(() => normalizeSiteUrl("http://moodle.example.edu")).toThrow();
    expect(normalizeSiteUrl("http://localhost:8080")).toBe("http://localhost:8080");
  });
});
