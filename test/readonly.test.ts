import { describe, expect, it } from "vitest";
import { MoodleClient } from "../src/moodle.js";
import { isReadOnlyFunction, READ_ONLY_FUNCTIONS } from "../src/readonly.js";

// Verbs that change state, create credentials or log "viewed" events.
const FORBIDDEN = /_(view|set|update|add|delete|create|remove|save|submit|mark|send|toggle|start|finish|process|unenrol|enrol|login|logout|call|upload|move|duplicate|import|reset|approve|cancel|confirm|register|request|accept|decline|follow|unfollow|lock|unlock|upgrade|hide|show|change|edit|post|reply|rate|vote|answer|launch|mute|unmute|store|revoke|grant|generate|insert|write|clear|purge|restore|backup|enable|disable|unassign|join|leave|invite|agree|evaluate|reveal|revert)_/;
const MUST_NOT_EXIST = [
  "tool_mobile_get_autologin_key",
  "tool_mobile_get_tokens_for_qr_login",
  "core_calendar_get_calendar_export_token",
  "core_files_get_unused_draft_itemid",
  "core_message_get_self_conversation",
  "mod_bigbluebuttonbn_get_join_url",
  "mod_lti_get_tool_launch_data",
  "mod_wiki_get_page_for_editing",
  "mod_lesson_get_page_data",
  "mod_quiz_get_attempt_data",
  "mod_chat_get_chat_latest_messages",
  "core_enrol_enrol_users",
  "core_message_send_instant_messages",
  "mod_assign_submit_for_grading",
  "mod_assign_save_submission",
  "mod_forum_add_discussion_post",
  "core_message_mark_all_notifications_as_read",
  "mod_quiz_start_attempt",
  "mod_quiz_view_quiz",
];

describe("read-only allowlist", () => {
  // The verb is the first read-looking word; "enrol", "block", "assign" earlier in the name are just component names.
  const READ_VERB = /_(get|search|list|check|is|fetch|find|data_for)(?=_|$)/;

  it("every function starts with a read verb after its component name", () => {
    expect([...READ_ONLY_FUNCTIONS].filter((n) => !READ_VERB.test(n))).toEqual([]);
  });

  // Read functions whose *noun* happens to look like a mutating verb (calendar "view" = a rendered month, etc.).
  const NOUN_FALSE_POSITIVES = new Set([
    "core_calendar_get_calendar_day_view",
    "core_calendar_get_calendar_monthly_view",
    "core_calendar_get_calendar_upcoming_view",
    "mod_bigbluebuttonbn_get_recordings_to_import",
    "mod_forum_get_discussion_post",
    "mod_glossary_get_entries_to_approve",
  ]);

  it("contains no mutating verbs after the read verb", () => {
    const bad = [...READ_ONLY_FUNCTIONS].filter((n) => {
      if (NOUN_FALSE_POSITIVES.has(n)) return false;
      const i = n.search(READ_VERB);
      return FORBIDDEN.test(n.slice(i) + "_");
    });
    expect(bad).toEqual([]);
  });

  it("does not contain known unsafe functions", () => {
    for (const n of MUST_NOT_EXIST) expect(isReadOnlyFunction(n), n).toBe(false);
  });

  it("keeps the functions the dedicated tools rely on", () => {
    for (const n of [
      "core_webservice_get_site_info",
      "core_enrol_get_users_courses",
      "core_calendar_get_action_events_by_timesort",
      "core_course_get_contents",
      "mod_assign_get_assignments",
      "gradereport_user_get_grade_items",
      "mod_forum_get_discussion_posts",
      "mod_quiz_get_attempt_review",
      "message_popup_get_popup_notifications",
    ]) expect(isReadOnlyFunction(n), n).toBe(true);
  });

  it("is enforced by the client before any request is made", async () => {
    let calls = 0;
    const c = new MoodleClient("https://m.example.edu", "T", async () => {
      calls++;
      return new Response("{}");
    });
    await expect(c.call("core_enrol_enrol_users", {})).rejects.toMatchObject({ code: "not_allowed" });
    expect(calls).toBe(0);
  });
});
