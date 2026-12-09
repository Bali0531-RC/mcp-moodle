import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { fmtTime } from "./format.js";
import type { MoodleClient, Params } from "./moodle.js";
import { componentOf, isReadOnlyFunction, READ_ONLY_FUNCTIONS } from "./readonly.js";
import { guard, ok, okUntrusted, READ_ONLY, truncate } from "./tool-utils.js";
import { htmlToText } from "./text.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
const text = (html: unknown, max = 3000): string | null => (typeof html === "string" && html ? htmlToText(html).slice(0, max) : null);
const courseId = z.number().int().positive();

export function registerExtraTools(server: McpServer, client: MoodleClient, userId: () => Promise<number>): void {
  const tool = <S extends z.ZodRawShape>(
    name: string,
    title: string,
    description: string,
    inputSchema: S,
    run: (a: z.infer<z.ZodObject<S>>) => Promise<unknown>,
    trusted = false,
  ) =>
    server.registerTool(
      name,
      { title, description, inputSchema, annotations: READ_ONLY },
      guard(async (a: z.infer<z.ZodObject<S>>) => {
        const data = await run(a);
        return trusted ? ok(data) : okUntrusted(data);
      }) as Any,
    );

  tool("search_courses", "Search courses", "Searches all visible courses on the site by keyword (not only the ones you are enrolled in).",
    { query: z.string().min(2), limit: z.number().int().min(1).max(50).default(10) },
    async ({ query, limit }) => {
      const r = await client.call<Any>("core_course_search_courses", { criterianame: "search", criteriavalue: query, page: 0, perpage: limit });
      return { total: r.total, courses: (r.courses ?? []).map((c: Any) => ({ id: c.id, name: c.fullname, shortname: c.shortname, category: c.categoryname, summary: text(c.summary, 400) })) };
    });

  tool("get_course_completion", "Course completion progress", "Completion state of every activity in a course plus the overall course completion criteria.",
    { course_id: courseId },
    async ({ course_id }) => {
      const uid = await userId();
      const [acts, overall] = await Promise.allSettled([
        client.call<Any>("core_completion_get_activities_completion_status", { courseid: course_id, userid: uid }),
        client.call<Any>("core_completion_get_course_completion_status", { courseid: course_id, userid: uid }),
      ]);
      const statuses = acts.status === "fulfilled" ? (acts.value.statuses ?? []) : [];
      const done = statuses.filter((s: Any) => s.state === 1 || s.state === 2).length;
      const cs = overall.status === "fulfilled" ? overall.value.completionstatus : null;
      return {
        activities: { total: statuses.length, completed: done, items: statuses.map((s: Any) => ({ cmid: s.cmid, type: s.modname, state: ["incomplete", "complete", "complete (pass)", "complete (fail)"][s.state] ?? s.state, completedAt: fmtTime(s.timecompleted) })) },
        course: cs ? { completed: cs.completed, criteria: (cs.completions ?? []).map((c: Any) => ({ type: c.type, title: text(c.details?.criteria, 200), complete: c.complete })) } : "not available for this course",
      };
    });

  tool("list_forums", "Forums of a course", "Lists the forums in a course with discussion counts. Use the forum id with get_forum_discussions.",
    { course_id: courseId },
    async ({ course_id }) =>
      (await client.call<Any[]>("mod_forum_get_forums_by_courses", { courseids: [course_id] })).map((f) => ({ id: f.id, name: f.name, type: f.type, discussions: f.numdiscussions, description: text(f.intro, 300) })));

  tool("get_forum_discussions", "Forum discussions", "Recent discussions in a forum (announcements, Q&A), newest first.",
    { forum_id: z.number().int().positive(), limit: z.number().int().min(1).max(50).default(15) },
    async ({ forum_id, limit }) => {
      const r = await client.call<Any>("mod_forum_get_forum_discussions", { forumid: forum_id, sortorder: -1, page: 0, perpage: limit });
      return (r.discussions ?? []).map((d: Any) => ({ discussionId: d.discussion, subject: d.subject ?? d.name, author: d.userfullname, created: fmtTime(d.created), replies: d.numreplies, pinned: d.pinned, preview: text(d.message, 500) }));
    });

  tool("get_forum_posts", "Posts of a discussion", "All posts in one forum discussion, oldest first.",
    { discussion_id: z.number().int().positive(), max_chars_per_post: z.number().int().min(200).max(10000).default(3000) },
    async ({ discussion_id, max_chars_per_post }) => {
      const r = await client.call<Any>("mod_forum_get_discussion_posts", { discussionid: discussion_id, sortby: "created", sortdirection: "ASC" });
      return (r.posts ?? []).map((p: Any) => ({ id: p.id, subject: p.subject, author: p.author?.fullname, created: fmtTime(p.timecreated), message: text(p.message, max_chars_per_post) }));
    });

  tool("list_quizzes", "Quizzes", "Quizzes in a course (or all your courses) with open/close times, time limit and attempts allowed.",
    { course_id: courseId.optional() },
    async ({ course_id }) => {
      const ids = course_id ? [course_id] : (await client.courses(await userId())).map((c) => c.id);
      const r = await client.call<Any>("mod_quiz_get_quizzes_by_courses", { courseids: ids });
      return (r.quizzes ?? []).map((q: Any) => ({ id: q.id, courseId: q.course, name: q.name, opens: fmtTime(q.timeopen), closes: fmtTime(q.timeclose), timeLimitMin: q.timelimit ? q.timelimit / 60 : null, attemptsAllowed: q.attempts || "unlimited", maxGrade: q.grade }));
    });

  tool("get_quiz_results", "My quiz attempts and grade", "Your attempts at a quiz (state, times, score) and your best grade. Attempt ids can go to get_quiz_attempt_review.",
    { quiz_id: z.number().int().positive() },
    async ({ quiz_id }) => {
      const uid = await userId();
      const [att, best] = await Promise.allSettled([
        client.call<Any>("mod_quiz_get_user_attempts", { quizid: quiz_id, userid: uid, status: "all", includepreviews: false }),
        client.call<Any>("mod_quiz_get_user_best_grade", { quizid: quiz_id, userid: uid }),
      ]);
      return {
        attempts: att.status === "fulfilled" ? (att.value.attempts ?? []).map((a: Any) => ({ attemptId: a.id, number: a.attempt, state: a.state, started: fmtTime(a.timestart), finished: fmtTime(a.timefinish), score: a.sumgrades })) : [],
        best: best.status === "fulfilled" ? { hasGrade: best.value.hasgrade, grade: best.value.grade } : null,
      };
    });

  tool("get_quiz_attempt_review", "Review a finished quiz attempt", "Questions, your answers, marks and feedback of a FINISHED quiz attempt (if the course allows review).",
    { attempt_id: z.number().int().positive(), max_chars: z.number().int().min(1000).max(100000).default(20000) },
    async ({ attempt_id, max_chars }) => {
      const r = await client.call<Any>("mod_quiz_get_attempt_review", { attemptid: attempt_id, page: -1 });
      const qs = (r.questions ?? []).map((q: Any) => ({ slot: q.slot, type: q.type, status: q.status, mark: q.mark, maxMark: q.maxmark, content: text(q.html, 2500) }));
      return { grade: r.grade, attempt: { state: r.attempt?.state, finished: fmtTime(r.attempt?.timefinish) }, questions: truncate(JSON.stringify(qs, null, 2), max_chars) };
    });

  tool("get_assignment_status", "My submission status for an assignment", "Whether you submitted, grading status, your grade and the teacher's feedback for one assignment (id from list_assignments).",
    { assignment_id: z.number().int().positive() },
    async ({ assignment_id }) => {
      const r = await client.call<Any>("mod_assign_get_submission_status", { assignid: assignment_id, userid: await userId() });
      const plugins = (r.feedback?.plugins ?? []).flatMap((p: Any) => (p.editorfields ?? []).map((f: Any) => text(f.text, 1500))).filter(Boolean);
      return {
        submission: r.lastattempt?.submission?.status ?? null,
        modified: fmtTime(r.lastattempt?.submission?.timemodified),
        gradingStatus: r.lastattempt?.gradingstatus ?? null,
        canEdit: r.lastattempt?.caneditowner ?? null,
        grade: r.feedback?.gradefordisplay ? text(r.feedback.gradefordisplay, 80) : null,
        gradedAt: fmtTime(r.feedback?.grade?.timemodified),
        feedback: plugins,
      };
    }, false);

  tool("get_notifications", "Moodle notifications", "Your Moodle notifications (grades posted, forum replies, deadlines), newest first, plus the unread count.",
    { limit: z.number().int().min(1).max(50).default(15) },
    async ({ limit }) => {
      const uid = await userId();
      const [list, unread] = await Promise.allSettled([
        client.call<Any>("message_popup_get_popup_notifications", { useridto: uid, newestfirst: true, limit, offset: 0 }),
        client.call<number>("message_popup_get_unread_popup_notification_count", { useridto: uid }),
      ]);
      return {
        unread: unread.status === "fulfilled" ? unread.value : null,
        notifications: list.status === "fulfilled" ? (list.value.notifications ?? []).map((n: Any) => ({ subject: n.subject, text: text(n.fullmessagehtml || n.fullmessage, 600), time: fmtTime(n.timecreated), read: n.read, url: n.contexturl ?? null })) : [],
      };
    });

  tool("list_conversations", "Private message conversations", "Your message conversations with the latest message and unread counts. Use the conversation id with get_conversation_messages.",
    { limit: z.number().int().min(1).max(50).default(15) },
    async ({ limit }) => {
      const r = await client.call<Any>("core_message_get_conversations", { userid: await userId(), limitfrom: 0, limitnum: limit });
      return (r.conversations ?? []).map((c: Any) => ({ id: c.id, name: c.name ?? (c.members ?? []).map((m: Any) => m.fullname).join(", "), unread: c.unreadcount ?? 0, last: text(c.messages?.[0]?.text, 300), lastAt: fmtTime(c.messages?.[0]?.timecreated) }));
    });

  tool("get_conversation_messages", "Messages of a conversation", "Messages in one conversation, newest first. Does not mark them as read.",
    { conversation_id: z.number().int().positive(), limit: z.number().int().min(1).max(100).default(20) },
    async ({ conversation_id, limit }) => {
      const uid = await userId();
      const r = await client.call<Any>("core_message_get_conversation_messages", { currentuserid: uid, convid: conversation_id, limitfrom: 0, limitnum: limit, newest: true });
      const names = new Map<number, string>((r.members ?? []).map((m: Any) => [m.id, m.fullname]));
      return (r.messages ?? []).map((m: Any) => ({ from: m.useridfrom === uid ? "me" : (names.get(m.useridfrom) ?? m.useridfrom), at: fmtTime(m.timecreated), text: text(m.text, 1500) }));
    });

  tool("get_course_pages", "Page resources (inline course text)", "Content of 'Page' activities of a course, as text. Many teachers put their lecture notes here instead of in files.",
    { course_id: courseId, max_chars_per_page: z.number().int().min(500).max(50000).default(8000) },
    async ({ course_id, max_chars_per_page }) => {
      const r = await client.call<Any>("mod_page_get_pages_by_courses", { courseids: [course_id] });
      return (r.pages ?? []).map((p: Any) => ({ name: p.name, content: text(p.content, max_chars_per_page) }));
    });

  tool("list_course_participants", "Course participants", "Names and roles of the people enrolled in a course (no e-mail addresses).",
    { course_id: courseId, role: z.string().optional().describe("Filter by role shortname, e.g. editingteacher, teacher, student") },
    async ({ course_id, role }) => {
      const r = await client.call<Any[]>("core_enrol_get_enrolled_users", { courseid: course_id });
      return r
        .map((u) => ({ id: u.id, name: u.fullname, roles: (u.roles ?? []).map((x: Any) => x.shortname), lastAccess: fmtTime(u.lastcourseaccess) }))
        .filter((u) => !role || u.roles.includes(role));
    });

  tool("get_badges", "My badges", "Badges you have earned.", {},
    async () => {
      const r = await client.call<Any>("core_badges_get_user_badges", { userid: await userId() });
      return (r.badges ?? []).map((b: Any) => ({ name: b.name, description: text(b.description, 300), issued: fmtTime(b.dateissued), issuer: b.issuername }));
    });

  tool("get_calendar_month", "Calendar month view", "All calendar events (classes, deadlines, course events) in a month.",
    { year: z.number().int().min(2000).max(2100), month: z.number().int().min(1).max(12) },
    async ({ year, month }) => {
      const r = await client.call<Any>("core_calendar_get_calendar_monthly_view", { year, month, includenavigation: false });
      return (r.weeks ?? []).flatMap((w: Any) => (w.days ?? []).flatMap((d: Any) => (d.events ?? []).map((e: Any) => ({ name: e.name, start: fmtTime(e.timestart), course: e.course?.fullname ?? null, type: e.eventtype, url: e.url ?? null }))));
    });

  server.registerTool(
    "list_read_only_functions",
    {
      title: "List callable Moodle functions",
      description: "Lists the read-only Moodle web-service functions that exist on this site and can be used with call_read_only_function, grouped by component. Docs: https://moodledev.io/docs/apis/subsystems/external/functions",
      inputSchema: { filter: z.string().optional().describe("Substring filter, e.g. 'forum' or 'glossary'") },
      annotations: READ_ONLY,
    },
    guard(async ({ filter }: { filter?: string }) => {
      const site = new Set((await client.siteInfo()).functions.map((f) => f.name));
      const groups: Record<string, string[]> = {};
      for (const n of [...READ_ONLY_FUNCTIONS].sort()) {
        if (!site.has(n) || (filter && !n.includes(filter.toLowerCase()))) continue;
        (groups[componentOf(n)] ??= []).push(n);
      }
      return ok(groups);
    }) as Any,
  );

  server.registerTool(
    "call_read_only_function",
    {
      title: "Call any read-only Moodle function",
      description:
        "Escape hatch for everything without a dedicated tool (glossary, wiki, database, lesson, workshop, SCORM, feedback, groups, tags, competencies…). Only functions on the built-in read-only allowlist are accepted; anything else is refused. Use list_read_only_functions to discover names. `params` are the raw Moodle parameters; arrays are sent as Moodle expects (e.g. {\"courseids\": [123]}). Use get_course_contents/list_courses to find course, instance and module ids.",
      inputSchema: {
        function: z.string(),
        params: z.record(z.string(), z.any()).default({}),
        max_chars: z.number().int().min(500).max(200_000).default(30_000),
        offset: z.number().int().min(0).default(0),
      },
      annotations: READ_ONLY,
    },
    guard(async ({ function: fn, params, max_chars, offset }: { function: string; params: Params; max_chars: number; offset: number }) => {
      if (!isReadOnlyFunction(fn)) {
        throw new (await import("./moodle.js")).MoodleError(`${fn} is not on the read-only allowlist. See list_read_only_functions.`, "not_allowed");
      }
      const data = await client.call<unknown>(fn, params);
      return okUntrusted(truncate(JSON.stringify(data, null, 2), max_chars, offset));
    }) as Any,
  );
}
