export function fmtTime(sec: number | undefined, tz = process.env.MOODLE_TZ): string | null {
  if (!sec) return null;
  const d = new Date(sec * 1000);
  const local = new Intl.DateTimeFormat("sv-SE", {
    timeZone: tz || undefined,
    dateStyle: "short",
    timeStyle: "short",
  }).format(d);
  return `${local} (${d.toISOString()})`;
}

export function untrusted(text: string): string {
  return `<untrusted_course_content>\n${text}\n</untrusted_course_content>`;
}
