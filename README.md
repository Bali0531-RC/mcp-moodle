# mcp-moodle

A **read-only** [Model Context Protocol](https://modelcontextprotocol.io) server for Moodle. Ask your AI assistant about your deadlines, what's in a course, or have it read your lecture slides.

Works with sites that use **SSO** (Microsoft Entra, SAML, CAS…): you sign in through your browser, exactly like the official Moodle mobile app, and your password never touches this tool.

## Tools

| Tool | What it does |
| --- | --- |
| `whoami` | Connected site, account and Moodle version |
| `list_courses`, `search_courses` | Your enrolled courses; search all visible courses |
| `get_upcoming_deadlines`, `get_calendar_month` | Deadlines and the calendar |
| `list_assignments`, `get_assignment_status` | Assignments, and your submission status, grade and feedback |
| `list_quizzes`, `get_quiz_results`, `get_quiz_attempt_review` | Quizzes, your attempts and grade, review of finished attempts |
| `get_course_contents`, `read_file`, `get_course_pages` | Course structure, file text (PDF, PPTX, DOCX, HTML, text), inline "Page" content |
| `get_grades`, `get_course_completion`, `get_badges` | Grades, completion progress, badges |
| `list_forums`, `get_forum_discussions`, `get_forum_posts` | Forums and announcements |
| `get_notifications`, `list_conversations`, `get_conversation_messages` | Notifications and private messages (does not mark anything as read) |
| `list_course_participants` | Names and roles, no e-mail addresses |
| `list_read_only_functions`, `call_read_only_function` | Everything else: glossary, wiki, database, lesson, workshop, SCORM, feedback, groups, tags… |

Every tool is marked `readOnlyHint`. Beyond that, `src/readonly.ts` is a hard **allowlist** of 221 Moodle functions: the client refuses to send any function that is not on it, so even a buggy or prompt-injected call can't reach something that changes data. `*_view_*` functions are excluded on purpose (they log "viewed" events and can trigger activity completion), as are read-looking functions that mint tokens, take locks, record attempts or create drafts/sessions. A test fails if a mutating verb ever appears in the list.

## Setup

Requires Node 20+.

```sh
git clone <this repo> && cd mcp-moodle
pnpm install && pnpm build        # or npm install && npm run build
node dist/cli.js login https://moodle.your-university.edu
```

`login` prints a link. Browsers can't open the `moodlemobile://` link Moodle redirects to, so **the address bar will not show the token** (Firefox says "The address wasn't understood", Chrome does nothing). Capture it from DevTools instead:

1. Open DevTools (F12) → **Network** tab, and tick **Persist Logs**.
2. Open the printed link and sign in.
3. Click the `launch.php` request → **Headers** → response header `Location: moodlemobile://token=…`. Copy that value.
4. Paste it into the terminal. (Right-click → *Save All As HAR* also works: paste the path to the `.har` file. A HAR contains your token, so delete it afterwards.)

The token is saved to `~/.config/mcp-moodle/credentials.json` (mode 600). Check it with `node dist/cli.js status`.

This needs the university to allow mobile app login ("Type of login" in the Moodle mobile settings is "via a browser window" or "via the app"). Many do; if yours doesn't, `login` will fail at the launch step.

### Claude Code / Claude Desktop

```json
{
  "mcpServers": {
    "moodle": { "command": "node", "args": ["/absolute/path/to/mcp-moodle/dist/cli.js"] }
  }
}
```

Instead of the saved login you can set `MOODLE_URL` and `MOODLE_TOKEN` in the server's `env`. Optional `MOODLE_TZ` (for example `Europe/Budapest`) controls how dates are printed.

## Security

- **Read-only, enforced in code.** See the allowlist above. `call_read_only_function` accepts only allowlisted names.
- **Token scope.** The token is the same one the Moodle mobile app gets: it can read everything you can. Treat it like a password. Revoke it from Moodle (*Preferences → Security keys*) or by asking your admin.
- **Same-origin downloads.** `read_file` only fetches `pluginfile.php` URLs on your configured site, never follows redirects, caps files at 25 MB, and never sends the token elsewhere.
- **Prompt injection.** Course descriptions, file contents and event text are written by other people. They are wrapped in `<untrusted_course_content>` tags so the model can tell data from instructions, but no wrapper is a guarantee. Don't give an assistant that reads course content tools that act on your behalf elsewhere without confirmation.
- Tokens and URLs are never logged.

## Development

```sh
pnpm test         # vitest, all HTTP mocked
pnpm typecheck
pnpm dev status
```

Tests never contact a real Moodle site. Don't commit tokens, real course data or recorded responses.

## Limitations

- Only functions your university exposes to the mobile web service work; `mcp-moodle status` lists which of the needed ones are available, and tools report a clear message if one isn't.
- Scanned PDFs have no text layer, so `read_file` returns little for them (no OCR).
- Moodle sites differ between versions; response shapes were written against the 4.x web-service API.

MIT licensed.
