import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { MoodleClient, type FetchLike } from "../src/moodle.js";
import { createServer } from "../src/server.js";

const SITE = "https://moodle.example.edu";

function fakeMoodle(): FetchLike {
  return async (url, init) => {
    if (url.includes("/webservice/pluginfile.php/")) {
      return new Response("Lecture one text", { headers: { "content-type": "text/plain" } });
    }
    const fn = (init!.body as URLSearchParams).get("wsfunction");
    const data: Record<string, unknown> = {
      core_webservice_get_site_info: { sitename: "Test", fullname: "Teszt Elek", username: "te", userid: 42, release: "4.5", functions: [] },
      core_enrol_get_users_courses: [
        { id: 1, shortname: "ALG", fullname: "Algorithms", enddate: 0 },
        { id: 2, shortname: "OLD", fullname: "Old course", enddate: 1000 },
      ],
      core_calendar_get_action_events_by_timesort: {
        events: [
          { id: 2, name: "HW2", eventtype: "due", modulename: "assign", timesort: 2_000_000_000, course: { id: 1, fullname: "Algorithms" } },
          { id: 1, name: "HW1", eventtype: "due", modulename: "assign", timesort: 1_900_000_000, course: { id: 1, fullname: "Algorithms" } },
        ],
      },
      core_course_get_contents: [
        {
          id: 1,
          name: "Week 1",
          modules: [
            { id: 1, name: "Slides", modname: "resource", visible: 1, contents: [{ type: "url", filename: "Ext link", filesize: 0, fileurl: "https://example.com/x" }, { type: "file", filename: "s.txt", filesize: 5, fileurl: `${SITE}/webservice/pluginfile.php/1/mod_resource/content/1/s.txt` }] },
            { id: 2, name: "Hidden", modname: "resource", visible: 0, contents: [] },
          ],
        },
      ],
    };
    if (fn === "core_enrol_get_enrolled_users") return new Response(JSON.stringify([{ id: 1, fullname: "Anna", email: "a@x.hu", roles: [{ shortname: "student" }] }, { id: 2, fullname: "Bela", roles: [{ shortname: "editingteacher" }] }]));
    if (fn === "mod_forum_get_forums_by_courses") return new Response(JSON.stringify([{ id: 9, name: "News", type: "news", numdiscussions: 3, intro: "<p>Hi</p>" }]));
    if (fn === "bad_function") return new Response(JSON.stringify({ exception: "e", errorcode: "accessexception", message: "nope" }));
    return new Response(JSON.stringify(data[fn!] ?? {}));
  };
}

async function connect() {
  const server = createServer(new MoodleClient(SITE, "TOK", fakeMoodle()));
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return client;
}
const textOf = (r: unknown) => ((r as { content: { text: string }[] }).content[0]!.text);

describe("MCP server", () => {
  it("exposes only read-only tools", async () => {
    const { tools } = await (await connect()).listTools();
    const names = tools.map((t) => t.name);
    for (const n of ["get_course_contents", "get_grades", "get_upcoming_deadlines", "list_assignments", "list_courses", "read_file", "whoami", "call_read_only_function", "list_read_only_functions", "get_forum_posts", "get_quiz_attempt_review", "get_notifications"]) {
      expect(names).toContain(n);
    }
    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
  });

  it("lists current courses and hides past ones", async () => {
    const c = await connect();
    const names = JSON.parse(textOf(await c.callTool({ name: "list_courses", arguments: {} }))).map((x: { name: string }) => x.name);
    expect(names).toEqual(["Algorithms"]);
    const all = JSON.parse(textOf(await c.callTool({ name: "list_courses", arguments: { include_past: true } })));
    expect(all).toHaveLength(2);
  });

  it("sorts deadlines and wraps content as untrusted", async () => {
    const t = textOf(await (await connect()).callTool({ name: "get_upcoming_deadlines", arguments: { days: 365 } }));
    expect(t).toContain("<untrusted_course_content>");
    expect(t.indexOf("HW1")).toBeLessThan(t.indexOf("HW2"));
  });

  it("skips hidden modules and reads files", async () => {
    const c = await connect();
    const contents = textOf(await c.callTool({ name: "get_course_contents", arguments: { course_id: 1 } }));
    expect(contents).toContain("Slides");
    expect(contents).not.toContain("Hidden");
    expect(JSON.parse(contents.replace(/<\/?untrusted_course_content>/g, ""))[0].items[0].links).toEqual([{ title: "Ext link", url: "https://example.com/x" }]);
    const url = /"url": "([^"]+s\.txt)"/.exec(contents)![1]!;
    expect(textOf(await c.callTool({ name: "read_file", arguments: { url } }))).toContain("Lecture one text");
  });

  it("lists participants without e-mails and filters by role", async () => {
    const c = await connect();
    const t = textOf(await c.callTool({ name: "list_course_participants", arguments: { course_id: 1, role: "editingteacher" } }));
    expect(t).toContain("Bela");
    expect(t).not.toContain("Anna");
    expect(textOf(await c.callTool({ name: "list_course_participants", arguments: { course_id: 1 } }))).not.toContain("a@x.hu");
  });

  it("call_read_only_function runs allowlisted functions and refuses the rest", async () => {
    const c = await connect();
    const good = await c.callTool({ name: "call_read_only_function", arguments: { function: "mod_forum_get_forums_by_courses", params: { courseids: [1] } } });
    expect(textOf(good)).toContain("News");
    for (const fn of ["core_enrol_enrol_users", "mod_assign_submit_for_grading", "core_message_send_instant_messages", "mod_quiz_view_quiz"]) {
      const r = await c.callTool({ name: "call_read_only_function", arguments: { function: fn, params: {} } });
      expect(r.isError, fn).toBe(true);
      expect(textOf(r)).toContain("allowlist");
    }
  });

  it("list_read_only_functions only shows functions that exist on the site", async () => {
    const r = JSON.parse(textOf(await (await connect()).callTool({ name: "list_read_only_functions", arguments: {} })));
    expect(r).toEqual({});
  });

  it("refuses to read files from other hosts", async () => {
    const r = await (await connect()).callTool({ name: "read_file", arguments: { url: "https://evil.example.com/pluginfile.php/1/a.txt" } });
    expect(r.isError).toBe(true);
  });
});
