#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { buildLaunchUrl, extractCallbackFromHar, newPassport, parseLaunchCallback } from "./auth.js";
import { configPath, deleteCredentials, loadCredentials, normalizeSiteUrl, saveCredentials } from "./config.js";
import { MoodleClient } from "./moodle.js";
import { createServer } from "./server.js";

const USAGE = `mcp-moodle: read-only MCP server for Moodle

  mcp-moodle login <site-url>   sign in through your browser (works with SSO) and save a token
  mcp-moodle status             show which account the saved token belongs to
  mcp-moodle logout             delete the saved token
  mcp-moodle [serve]            run the MCP server on stdio (default)

Env overrides: MOODLE_URL, MOODLE_TOKEN, MOODLE_TZ`;

async function login(rawUrl: string | undefined) {
  if (!rawUrl) throw new Error("Usage: mcp-moodle login <site-url>");
  const site = normalizeSiteUrl(rawUrl);
  const passport = newPassport();
  console.error(`1. Open DevTools first (F12 → Network tab, enable "Persist Logs"), then open this link and sign in:\n\n   ${buildLaunchUrl(site, passport)}\n`);
  console.error(
    "2. The browser cannot open moodlemobile:// links, so the address bar will NOT show the token. Find the request to\n" +
      "   launch.php in the Network tab; its response header `Location: moodlemobile://token=...` is what we need.\n" +
      "   Paste that value here (the whole Location line is fine), or the path to a saved .har file.\n",
  );
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  let pasted = (await rl.question("Location / token / .har path: ")).trim().replace(/^["']|["']$/g, "");
  rl.close();
  if (/\.har$/i.test(pasted)) {
    pasted = extractCallbackFromHar(await readFile(pasted, "utf8"));
    console.error("Found the redirect in the HAR file. It contains your token, so delete that file afterwards.");
  }
  const { token, siteIdMatches } = parseLaunchCallback(pasted, site, passport);
  if (!siteIdMatches) console.error("warning: site id in the link does not match this site/passport; continuing, but check the URL.");
  const info = await new MoodleClient(site, token).siteInfo();
  await saveCredentials({ url: site, token });
  console.error(`\nLogged in to ${info.sitename} as ${info.fullname}. Saved to ${configPath()} (mode 600).`);
}

async function status() {
  const c = await loadCredentials();
  if (!c) throw new Error("Not logged in. Run: mcp-moodle login <site-url>");
  const i = await new MoodleClient(c.url, c.token).siteInfo();
  console.error(`${i.sitename} (Moodle ${i.release}) as ${i.fullname} [${i.username}]`);
  const fns = new Set(i.functions.map((f) => f.name));
  for (const f of [
    "core_enrol_get_users_courses",
    "core_calendar_get_action_events_by_timesort",
    "core_course_get_contents",
    "mod_assign_get_assignments",
    "gradereport_user_get_grade_items",
  ]) {
    console.error(`  ${fns.has(f) ? "ok     " : "MISSING"} ${f}`);
  }
}

async function serve() {
  const c = await loadCredentials();
  if (!c) {
    console.error("Not logged in. Run: mcp-moodle login <site-url>  (or set MOODLE_URL and MOODLE_TOKEN)");
    process.exit(1);
  }
  await createServer(new MoodleClient(c.url, c.token)).connect(new StdioServerTransport());
}

const [cmd = "serve", arg] = process.argv.slice(2);
try {
  if (cmd === "login") await login(arg);
  else if (cmd === "status") await status();
  else if (cmd === "logout") (await deleteCredentials(), console.error("Logged out."));
  else if (cmd === "serve") await serve();
  else console.error(USAGE);
} catch (e) {
  console.error(`error: ${(e as Error).message}`);
  process.exit(1);
}
