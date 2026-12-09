import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface Credentials {
  url: string;
  token: string;
}

export function configPath(): string {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "mcp-moodle", "credentials.json");
}

/** Normalises a user-supplied site URL to its https origin + path prefix, without trailing slash. */
export function normalizeSiteUrl(raw: string): string {
  const u = new URL(raw.trim());
  if (u.protocol !== "https:") {
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
    if (!(u.protocol === "http:" && local)) {
      throw new Error("Moodle URL must use https://");
    }
  }
  return (u.origin + u.pathname).replace(/\/+$/, "");
}

/** Environment variables win over the saved file so CI/containers can inject secrets. */
export async function loadCredentials(
  env: NodeJS.ProcessEnv = process.env,
  path = configPath(),
): Promise<Credentials | null> {
  if (env.MOODLE_URL && env.MOODLE_TOKEN) {
    return { url: normalizeSiteUrl(env.MOODLE_URL), token: env.MOODLE_TOKEN.trim() };
  }
  try {
    const parsed = JSON.parse(await readFile(path, "utf8")) as Partial<Credentials>;
    if (parsed.url && parsed.token) {
      return { url: normalizeSiteUrl(parsed.url), token: parsed.token };
    }
  } catch {
    /* no saved login */
  }
  return null;
}

export async function saveCredentials(c: Credentials, path = configPath()): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, JSON.stringify(c, null, 2), { mode: 0o600 });
  await chmod(path, 0o600);
}

export async function deleteCredentials(path = configPath()): Promise<void> {
  await rm(path, { force: true });
}
