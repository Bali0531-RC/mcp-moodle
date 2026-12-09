import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { fmtTime, untrusted } from "./format.js";
import { MoodleClient } from "./moodle.js";
import { registerExtraTools } from "./tools-extra.js";
import { fail, guard, ok, READ_ONLY } from "./tool-utils.js";
import { extractFileText, htmlToText } from "./text.js";

const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;

export function createServer(client: MoodleClient): McpServer {
  const server = new McpServer({ name: "mcp-moodle", version: "0.1.0" });
  let userIdCache: number | undefined;
  const userId = async () => (userIdCache ??= (await client.siteInfo()).userid);

  server.registerTool(
    "whoami",
    {
      title: "Moodle site and user info",
      description: "Shows which Moodle site and account the server is connected to, and its Moodle version.",
      annotations: READ_ONLY,
    },
    guard(async () => {
      const i = await client.siteInfo();
      return ok({ site: i.sitename, user: i.fullname, username: i.username, userId: i.userid, release: i.release });
    }),
  );

  server.registerTool(
    "list_courses",
    {
      title: "List my courses",
      description: "Lists the courses the user is enrolled in (id, name, progress). Use the ids with other tools.",
      inputSchema: { include_past: z.boolean().default(false).describe("Include courses whose end date has passed") },
      annotations: READ_ONLY,
    },
    guard(async ({ include_past }) => {
      const now = Date.now() / 1000;
      const courses = (await client.courses(await userId()))
        .filter((c) => include_past || !c.enddate || c.enddate > now)
        .map((c) => ({ id: c.id, name: c.fullname, shortname: c.shortname, progress: c.progress ?? null, hidden: c.hidden ?? false }));
      return ok(courses);
    }),
  );

  server.registerTool(
    "get_upcoming_deadlines",
    {
      title: "Upcoming deadlines",
      description:
        "Deadlines and other actionable calendar events (assignments, quizzes, …) in the next N days, soonest first. Overdue items are included when requested.",
      inputSchema: {
        days: z.number().int().min(1).max(365).default(14),
        include_overdue_days: z.number().int().min(0).max(90).default(0).describe("Also include items that were due this many days ago"),
        limit: z.number().int().min(1).max(100).default(30),
      },
      annotations: READ_ONLY,
    },
    guard(async ({ days, include_overdue_days, limit }) => {
      const now = Math.floor(Date.now() / 1000);
      const events = await client.upcomingEvents(now - include_overdue_days * 86400, now + days * 86400, limit);
      const rows = events
        .sort((a, b) => a.timesort - b.timesort)
        .map((e) => ({
          title: e.name,
          course: e.course?.fullname ?? null,
          due: fmtTime(e.timesort),
          overdue: e.timesort < now,
          type: e.modulename ?? e.eventtype,
          action: e.action?.name ?? null,
          url: e.url ?? null,
        }));
      return ok(rows.length ? untrusted(JSON.stringify(rows, null, 2)) : "No deadlines in that window.");
    }),
  );

  server.registerTool(
    "list_assignments",
    {
      title: "Assignments of a course",
      description: "Assignments with due dates and descriptions for one course (or all courses if course_id is omitted).",
      inputSchema: { course_id: z.number().int().positive().optional() },
      annotations: READ_ONLY,
    },
    guard(async ({ course_id }) => {
      const ids = course_id ? [course_id] : (await client.courses(await userId())).map((c) => c.id);
      const result = await client.assignments(ids);
      const rows = result.flatMap((c) =>
        c.assignments.map((a) => ({
          course: c.courseName,
          courseId: c.courseId,
          assignmentId: a.id,
          name: a.name,
          opens: fmtTime(a.allowsubmissionsfromdate),
          due: fmtTime(a.duedate),
          cutoff: fmtTime(a.cutoffdate),
          description: a.intro ? htmlToText(a.intro).slice(0, 1500) : null,
          attachments: (a.introattachments ?? []).map((f) => ({ name: f.filename, size: f.filesize, url: f.fileurl })),
        })),
      );
      return ok(untrusted(JSON.stringify(rows, null, 2)));
    }),
  );

  server.registerTool(
    "get_course_contents",
    {
      title: "Course contents",
      description:
        "Sections, activities and downloadable files of a course (lecture slides, PDFs…). File entries include a `url` for read_file.",
      inputSchema: { course_id: z.number().int().positive() },
      annotations: READ_ONLY,
    },
    guard(async ({ course_id }) => {
      const sections = await client.courseContents(course_id);
      const out = sections
        .map((s) => ({
          section: s.name,
          items: s.modules
            .filter((m) => m.visible !== 0)
            .map((m) => ({
              name: m.name,
              type: m.modname,
              url: m.url ?? null,
              files: (m.contents ?? [])
                .filter((c) => c.type === "file")
                .map((f) => ({ name: f.filename, size: f.filesize, mime: f.mimetype ?? null, modified: fmtTime(f.timemodified), url: f.fileurl })),
              links: (m.contents ?? []).filter((c) => c.type === "url").map((l) => ({ title: l.filename, url: l.fileurl })),
            })),
        }))
        .filter((s) => s.items.length);
      return ok(untrusted(JSON.stringify(out, null, 2)));
    }),
  );

  server.registerTool(
    "read_file",
    {
      title: "Read a course file as text",
      description:
        "Downloads a course file by its `url` (from get_course_contents) and returns extracted text. Supports PDF, PPTX, DOCX, HTML and plain text. Output is truncated to max_chars.",
      inputSchema: {
        url: z.string().url(),
        max_chars: z.number().int().min(500).max(200_000).default(30_000),
        offset: z.number().int().min(0).default(0).describe("Character offset, for reading long files in chunks"),
      },
      annotations: READ_ONLY,
    },
    guard(async ({ url, max_chars, offset }) => {
      const f = await client.downloadFile(url, MAX_DOWNLOAD_BYTES);
      const ex = await extractFileText(f.name, f.mime, f.data);
      if (ex.kind === "unsupported") return { content: [{ type: "text", text: ex.reason }], isError: true };
      const text = ex.text.trim();
      const slice = text.slice(offset, offset + max_chars);
      const more = offset + max_chars < text.length ? `\n[truncated: ${text.length} chars total, continue with offset=${offset + max_chars}]` : "";
      return ok(untrusted(`${f.name}\n\n${slice}${more}`));
    }),
  );

  server.registerTool(
    "get_grades",
    {
      title: "Grades of a course",
      description: "Grade items with the user's grade, range and feedback for one course.",
      inputSchema: { course_id: z.number().int().positive() },
      annotations: READ_ONLY,
    },
    guard(async ({ course_id }) => {
      const r = await client.gradeItems(course_id, await userId());
      const items = (r.usergrades[0]?.gradeitems ?? []).map((g) => ({
        item: g.itemname ?? "Course total",
        grade: g.gradeformatted ?? null,
        max: g.grademax ?? null,
        percentage: g.percentageformatted ?? null,
        feedback: g.feedback ? htmlToText(g.feedback) : null,
      }));
      return ok(untrusted(JSON.stringify(items, null, 2)));
    }),
  );

  registerExtraTools(server, client, userId);
  return server;
}
