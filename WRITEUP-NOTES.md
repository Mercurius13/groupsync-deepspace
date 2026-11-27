GroupSync on DeepSpace — writeup notes (short version)

Points to write the submission from. The full, dated agent log is archived outside the repo. Jason owns "Deliberately excluded from scope" and "What Jason verified or changed"; the agent never edits them.

## What it is
- A collaborative writing app for group assignments.
- Every edit is logged on the server against the verified user.
- Teachers get, after the group submits:
  - a replay of how the document was written;
  - a per-student contribution report with flags and evidence.
- The teacher makes the call: nothing changes a grade, and students never see scores or flags.

## DeepSpace used (and where)
- **Auth (verifyJwt):** the verified JWT is the only identity, for the editor socket, the log route and every action (`src/server/`).
- **Documents feature** (Tiptap, useYjsRoom, presence and named carets): the editor (`src/pages/(app)/(protected)/documents/`).
- **YjsRoom subclass (AppYjsRoom):** logs every applied update with its sender (`worker.ts`).
- **Per-document Yjs roles:** group members write; staff read only after submission (`realtime-routes.ts`, `group-access.ts`).
- **Records, RBAC and server actions:** the org model, groups, reports, decisions and feedback. Private collections are closed to every role and reached only through role-checked actions (`src/schemas/`, `src/actions/`).
- **Action tools** (get, create, update, query, deleteWhere, integration): every write and cascade, with no direct database or HTTP plumbing.
- **email/send integration:** join-code invites (`src/actions/invites.ts`).
- **Testing** (`deepspace test run`, the Playwright users fixture): 24 e2e tests and 83 unit tests.

## Not used, and why
- **DeepSpace AI:** an AI quality score was built, but the owner account had no AI credits and there was no time, so it was removed along with the template's AI agent routes.
- **Cron:** nothing runs on a schedule; reports are computed when opened.
- **Stripe:** no payments.
- **LiveKit:** no audio or video.
- **Messaging:** students must never be notified of flags.
- **Canvas:** the documents are text.
- **Files:** .docx imports convert in the browser, so nothing is stored. The template's file proxy is closed.
- **cloudconvert:** would send students' files to a third party at $0.023 per import; mammoth runs in the browser for free.
- **Other integrations:** no use in a class writing tool. The browser integration proxy is closed.
- **Secrets:** none; the app holds no keys.

## Main tradeoff
- **Store the raw edit log; derive everything later.** Every Yjs update is stored per verified user, and every metric, flag and replay frame is derived from it when needed.
- **Cost:** more storage, and computation when a report opens. Reports are cached and recomputed only when the log or the settings change.
- **Benefit:**
  - weights and thresholds can change without losing history;
  - every number can be reproduced from the log;
  - the replay is exact.
- **Escape hatch:** teachers can finalise grades, which deletes the keystroke log.

## Key decisions
- **Access:**
  - Only the app owner is admin, and the admin designates teachers.
  - Students see only their own group's document.
  - Staff get nothing before submission and read-only access after.
  - Students keep edit access after submitting, but edits after submission are listed, not scored.
- **Fail closed:**
  - Any lookup failure denies access.
  - Unknown and forbidden IDs get the same answer, so nobody can probe which exist.
- **Membership snapshot at submission:** later moves don't change scores.
  - Reopening lets the group resubmit and takes a fresh snapshot.
  - A student removed in between is credited with nothing, and none of their text goes to a teammate.
- **Moves aren't pastes:** text that was deleted and put back (cut and paste, or undo) is credited character by character to whoever first wrote it.
- **Credit beyond surviving text:** revising a teammate's text earns a little credit, and having your own text deleted by teammates still counts for something.
- **Offline typing:** edits that arrive when a student reconnects are tagged as typed offline, never as pasted.
- **.docx import:** marked by an entry in the document's `imports` map, written in the same edit as the content, and counted at a lower weight.
- **"Last minute":** relative to the time between the assignment's creation and its due date, and only for a student who stands out from teammates.
- **Fast typing:** flags typing faster than a person can (more than 900 characters a minute), which catches pasting in small pieces.
- **Calibration, not machine learning:**
  - Teachers mark flags as useful or false alarms, or say a student should have been flagged.
  - The app suggests thresholds once it has at least 5 marks per setting.
  - Nothing changes until a teacher saves.
- **Finalising grades:** irreversible. It deletes the keystroke log, freezes the report and locks the document.
- **Join-code lockout:** 5 wrong codes in 10 minutes locks joining. Invited emails are kept, visible to staff only, to show who has joined.

## What was built (by phase)
- **P0:** the server-side attribution log, raw updates as the source of truth, fail-closed roles.
- **P1:** departments, courses and sections; teachers designated by the admin; 6-character join codes.
- **P2:** assignments, groups and a document per group; submission; access driven by the group.
- **P3:** the analysis engine (surviving text by person and content type, sessions, deletions, the hypothetical share, integrity notes) and a cached report.
- **P4:** the replay. It plays edit by edit, takes at most 30 s at 1× (faster at 4× and 16×), has a scrubber, `?t=` deep links and author colours, and streams in while loading.
- **P5:**
  - Flags: rule, threshold, measured value, and evidence that links into the replay.
  - Teacher decisions with notes and history.
  - Flag feedback, per-assignment settings and calibration.
- **P8:** tables, with numeric cells weighted separately.
- **P10:** emailing the join code, with an invite list.
- **P11:** .docx import.
- **Later additions:**
  - reopen;
  - finalise;
  - remove a student;
  - replace a teacher;
  - admin deletes that cascade;
  - the join-code lockout;
  - Documents and Groups tabs;
  - names instead of IDs.

## Security / audit (2026-11-27)
- **Every server action** checks the caller's role, and has a test that outsiders are refused.
- **Private collections** are closed to every role.
- **The rooms are reachable from outside only by:**
  - reading the log (staff, after submission);
  - the editor's WebSocket.
  The history-delete endpoint is internal only.
- **Two template proxies closed:**
  - browser access to integrations (a student could otherwise spend the owner's credits);
  - the file proxy.
- **Removed:**
  - the template's share-dialog email lookup, which let users test whether an email had an account;
  - the AI agent routes.
- **Clean sweep:** no hard-coded IDs, emails or secrets; debug logging only in local dev.

## Tests
- **Unit (83):** exact attribution fixtures for every flag rule, moves, offline bursts, imports, tables, the replay engine and its pacing, calibration, settings validation, invites and the join lockout.
- **E2E (24, with two to five real accounts):**
  - per-user attribution;
  - access before and after submission;
  - refusal paths;
  - report caching;
  - replay and deep links;
  - decisions and feedback;
  - reopen and finalise;
  - tables, import, invites and lockout.
- **Demo seed:** `tests/demo-seed.spec.ts` writes three demo groups in real time: a healthy one (moves, teammate edits, a table), a last-minute paster, and a low-contribution group (import, churn, fast typing).
- **Fixture:** the group tests need a "Test fixture" section with Alice as teacher, created once by the admin.

## Known gaps (open)
- **Import formats:** .docx only. No .pptx, PDF, .odt or Google formats.
- **Finalising can't be undone,** by design. Yjs still stores the text's own CRDT history; only the per-person log is deleted.
- **Offline-tag spoofing:** a modified client could disguise a paste as an offline catch-up. A normal browser can't.
- **Calibration:** treats each condition of a two-condition rule on its own.
- **Join-code lockout:** the e2e test leaves Evelyn locked out for 10 minutes after each run; wrong attempts are never cleaned up.
- **Admin-only success paths** (replace teacher, the deletes, refusing to unmark someone who still teaches) are verified by hand only.
- **Log size:** no automatic compaction; only finalising deletes a log.
- **Demo data is local:** the seed script runs against a local server, so a fresh deploy starts empty.

Deliberately excluded from scope (Jason's notes — keep)
.pptx (PowerPoint): not supported. DeepSpace has no collaborative slide editor, and an uploaded .pptx carries only its final state — no per-user edit history — so any per-student attribution would be fabricated. Doing it properly means building a collaborative slide editor on Yjs (same attribution log would then apply). That is the first item under "What's next".
.docx: import only. Imported content is attributed to the importer and marked imported; it cannot be split by original author. No .docx export.
Not built: LMS sync, notifications beyond join-code email, peer evaluations, payments.

What Jason verified or changed (Jason only)
[ ] Two-user attribution test (P0) — result:
[ ] Viewer can't type / non-invited blocked — result:
[ ] Hibernation (idle 10+ min) logging still works — result:
[ ] Fail-closed resolveDocsYjsRole (missing collection no longer grants member) — found in SDK template, verified fix:
[ ] Metrics fixture numbers checked by hand — result:
[ ] Server-action rejection tests reviewed — result:
[ ] Live URL core path walked end-to-end — result:
Changes I made myself / agent output I rejected:
What's next (if I had more time)
Collaborative slides on Yjs so .pptx-style work is attributable.

Agent suggestions for "What's next" (Jason to keep or drop):
- Collaborative slides on Yjs (as above), then .pptx export.
- LMS sync (Canvas, Blackboard) for rosters and grades.
- Server-side keyframes for very long documents.
- Peer evaluations alongside the contribution report.
