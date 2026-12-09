import { describe, expect, it } from "vitest";
import { flattenParams, MoodleClient, MoodleError, type FetchLike } from "../src/moodle.js";

const SITE = "https://moodle.example.edu";
const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status });

describe("flattenParams", () => {
  it("encodes PHP-style arrays and booleans", () => {
    expect(flattenParams({ courseids: [1, 2], opts: [{ name: "a", value: true }], n: 5 })).toEqual([
      ["courseids[0]", "1"],
      ["courseids[1]", "2"],
      ["opts[0][name]", "a"],
      ["opts[0][value]", "1"],
      ["n", "5"],
    ]);
  });
});

describe("MoodleClient", () => {
  it("posts form-encoded with token and json format", async () => {
    let seen: { url: string; body: URLSearchParams } | undefined;
    const f: FetchLike = async (url, init) => {
      seen = { url, body: init!.body as URLSearchParams };
      return json([]);
    };
    await new MoodleClient(SITE, "TOK", f).courses(7);
    expect(seen!.url).toBe(`${SITE}/webservice/rest/server.php`);
    expect(seen!.body.get("wstoken")).toBe("TOK");
    expect(seen!.body.get("wsfunction")).toBe("core_enrol_get_users_courses");
    expect(seen!.body.get("moodlewsrestformat")).toBe("json");
    expect(seen!.body.get("userid")).toBe("7");
  });

  it("turns Moodle exception payloads into MoodleError", async () => {
    const c = new MoodleClient(SITE, "T", async () => json({ exception: "x", errorcode: "invalidtoken", message: "bad" }));
    await expect(c.siteInfo()).rejects.toMatchObject({ code: "invalidtoken", message: "bad" });
    await expect(c.siteInfo()).rejects.toBeInstanceOf(MoodleError);
  });

  it("only downloads same-origin pluginfile URLs", async () => {
    const calls: string[] = [];
    const c = new MoodleClient(SITE, "TOK", async (u) => {
      calls.push(u);
      return new Response("data", { headers: { "content-type": "text/plain; charset=utf-8" } });
    });
    for (const bad of [
      "https://evil.example.com/pluginfile.php/1/x.pdf",
      `${SITE}/user/profile.php?id=1`,
      "https://moodle.example.edu.evil.com/pluginfile.php/1/x",
      "not a url",
    ]) {
      await expect(c.downloadFile(bad, 1000)).rejects.toMatchObject({ code: "forbidden_url" });
    }
    expect(calls).toHaveLength(0);

    const r = await c.downloadFile(`${SITE}/pluginfile.php/5/mod_resource/content/1/notes.txt`, 1000);
    expect(r.name).toBe("notes.txt");
    expect(r.mime).toBe("text/plain");
    const u = new URL(calls[0]!);
    expect(u.pathname).toBe("/webservice/pluginfile.php/5/mod_resource/content/1/notes.txt");
    expect(u.searchParams.get("token")).toBe("TOK");
  });

  it("keeps already-webservice URLs intact and enforces the size limit", async () => {
    const c = new MoodleClient(SITE, "T", async () => new Response("x".repeat(50)));
    await expect(c.downloadFile(`${SITE}/webservice/pluginfile.php/1/a/b.txt`, 10)).rejects.toMatchObject({ code: "too_large" });
  });
});
