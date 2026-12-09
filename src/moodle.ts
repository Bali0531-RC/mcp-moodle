import { isReadOnlyFunction } from "./readonly.js";

export class MoodleError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = "MoodleError";
  }
}

type Param = string | number | boolean | Param[] | { [k: string]: Param };
export type Params = Record<string, Param>;
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Moodle web-service arrays use PHP-style keys: `courseids[0]=1`, `options[0][name]=x`. */
export function flattenParams(params: Params, prefix = "", out: [string, string][] = []): [string, string][] {
  for (const [k, v] of Object.entries(params)) {
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) {
      v.forEach((item, i) =>
        typeof item === "object" && item !== null
          ? flattenParams(item as Params, `${key}[${i}]`, out)
          : out.push([`${key}[${i}]`, String(item)]),
      );
    } else if (typeof v === "object" && v !== null) {
      flattenParams(v as Params, key, out);
    } else {
      out.push([key, typeof v === "boolean" ? (v ? "1" : "0") : String(v)]);
    }
  }
  return out;
}

export interface SiteInfo {
  sitename: string;
  fullname: string;
  username: string;
  userid: number;
  release: string;
  functions: { name: string }[];
}
export interface Course {
  id: number;
  shortname: string;
  fullname: string;
  enddate?: number;
  progress?: number | null;
  hidden?: boolean;
}
export interface CalendarEvent {
  id: number;
  name: string;
  description?: string;
  eventtype: string;
  modulename?: string;
  timesort: number;
  course?: { id: number; fullname: string };
  url?: string;
  action?: { name: string; actionable: boolean; itemcount?: number };
}
export interface CourseFile {
  filename: string;
  filesize: number;
  fileurl: string;
  mimetype?: string;
  timemodified?: number;
}
export interface CourseModule {
  id: number;
  name: string;
  modname: string;
  url?: string;
  visible?: number;
  description?: string;
  contents?: (CourseFile & { type?: string })[];
}
export interface CourseSection {
  id: number;
  name: string;
  summary?: string;
  modules: CourseModule[];
}
export interface Assignment {
  id: number;
  cmid: number;
  name: string;
  duedate: number;
  allowsubmissionsfromdate: number;
  cutoffdate: number;
  intro?: string;
  introattachments?: CourseFile[];
}

/** Read-only Moodle REST client. Never calls anything that mutates state. */
export class MoodleClient {
  private readonly origin: string;
  constructor(
    readonly baseUrl: string,
    private readonly token: string,
    private readonly fetchFn: FetchLike = (u, i) => fetch(u, i),
    private readonly timeoutMs = 30_000,
  ) {
    this.origin = new URL(baseUrl).origin;
  }

  async call<T>(wsfunction: string, params: Params = {}): Promise<T> {
    if (!isReadOnlyFunction(wsfunction)) {
      throw new MoodleError(`${wsfunction} is not on the read-only allowlist.`, "not_allowed");
    }
    const body = new URLSearchParams(flattenParams({ ...params }));
    body.set("wstoken", this.token);
    body.set("wsfunction", wsfunction);
    body.set("moodlewsrestformat", "json");
    const res = await this.fetchFn(`${this.baseUrl}/webservice/rest/server.php`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) throw new MoodleError(`HTTP ${res.status} from Moodle`, "http");
    const json = (await res.json()) as unknown;
    if (json && typeof json === "object" && "exception" in json) {
      const e = json as { errorcode?: string; message?: string };
      throw new MoodleError(e.message ?? "Moodle error", e.errorcode ?? "unknown");
    }
    return json as T;
  }

  siteInfo() {
    return this.call<SiteInfo>("core_webservice_get_site_info");
  }

  async courses(userid: number): Promise<Course[]> {
    return this.call<Course[]>("core_enrol_get_users_courses", { userid });
  }

  async upcomingEvents(fromSec: number, toSec: number, limit = 50): Promise<CalendarEvent[]> {
    const r = await this.call<{ events: CalendarEvent[] }>("core_calendar_get_action_events_by_timesort", {
      timesortfrom: fromSec,
      timesortto: toSec,
      limitnum: limit,
    });
    return r.events;
  }

  courseContents(courseid: number) {
    return this.call<CourseSection[]>("core_course_get_contents", { courseid });
  }

  async assignments(courseIds: number[]): Promise<{ courseId: number; courseName: string; assignments: Assignment[] }[]> {
    const r = await this.call<{ courses: { id: number; fullname: string; assignments: Assignment[] }[] }>(
      "mod_assign_get_assignments",
      { courseids: courseIds },
    );
    return r.courses.map((c) => ({ courseId: c.id, courseName: c.fullname, assignments: c.assignments }));
  }

  gradeItems(courseid: number, userid: number) {
    return this.call<{
      usergrades: {
        gradeitems: {
          itemname: string | null;
          itemtype: string;
          gradeformatted?: string;
          grademax?: number;
          percentageformatted?: string;
          feedback?: string;
        }[];
      }[];
    }>("gradereport_user_get_grade_items", { courseid, userid });
  }

  /** Only same-origin Moodle file URLs are fetched, so the token can never be sent to another host. */
  isSiteFileUrl(raw: string): boolean {
    try {
      const u = new URL(raw);
      return u.origin === this.origin && /\/(webservice\/)?pluginfile\.php\//.test(u.pathname);
    } catch {
      return false;
    }
  }

  async downloadFile(fileUrl: string, maxBytes: number): Promise<{ data: Uint8Array; mime: string; name: string }> {
    if (!this.isSiteFileUrl(fileUrl)) {
      throw new MoodleError("Only Moodle pluginfile URLs on the configured site can be downloaded.", "forbidden_url");
    }
    const u = new URL(fileUrl);
    u.pathname = u.pathname.replace("/pluginfile.php/", "/webservice/pluginfile.php/").replace("/webservice/webservice/", "/webservice/");
    u.searchParams.set("token", this.token);
    const res = await this.fetchFn(u.toString(), { redirect: "error", signal: AbortSignal.timeout(this.timeoutMs) });
    if (!res.ok) throw new MoodleError(`HTTP ${res.status} downloading file`, "http");
    const declared = Number(res.headers.get("content-length") ?? 0);
    if (declared > maxBytes) throw new MoodleError(`File is ${declared} bytes, over the ${maxBytes} byte limit.`, "too_large");
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) throw new MoodleError(`File is over the ${maxBytes} byte limit.`, "too_large");
    const name = decodeURIComponent(u.pathname.split("/").pop() ?? "file");
    return { data: buf, mime: res.headers.get("content-type")?.split(";")[0] ?? "", name };
  }
}
