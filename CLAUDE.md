See [AGENTS.md](./AGENTS.md).

# GroupSync on DeepSpace — build spec (short)

Collaborative group writing. Every edit is attributed server-side to a verified user, the history replays, and teachers get evidence about each student's contribution. The teacher makes the call.

## Ground rules
- Deadline: Fri 2026-11-27 23:59 ET. Deploy with `npx deepspace deploy` (commit first).
- Platform primitives first (docs.deep.space/llms.txt, `node_modules/deepspace/dist/*.d.ts`). If you skip one, say why in WRITEUP-NOTES.
- Pin `deepspace@0.44.2`: the private `getDoc()` cast in AppYjsRoom depends on it.
- Never run `app init --new-id`. Never print or commit secrets or `.dev.vars`.
- Demo content is labelled "Demo data".
- Server actions bypass RBAC: every action checks the caller's role itself, and every refusal path has a test.
- WRITEUP-NOTES: never edit "What Jason verified or changed" or "Deliberately excluded from scope".
- End of each change: typecheck, lint, `vitest`, `deepspace test run e2e`.

## Status
- **Done:** P0 attribution · P1 org · P2 groups and submission · P3 reports · P4 replay · P5 flags and decisions · P8 tables · P10 email invites · P11 .docx import · P12 audit (+ re-audit).
- **Removed:** P6 deploy phase · P7 AI (no DeepSpace AI anywhere) · P9 student self-view.
- **Demo data:** `tests/demo-seed.spec.ts` (off unless `DEMO_SEED=1`) has Alice, Bob and Dave write Lab 200, Lab 218 and the business plan in real time (~90 min) into Alice's section.

## Access rules (authoritative)
- **Admin:**
  - Only the app owner is admin (`isDepartmentAdmin`, never the platform role).
  - The admin designates teachers and assigns or replaces them; a section always keeps a teacher.
- **Students:**
  - Join by code (5 wrong codes per 10 min locks joining) or are added by staff.
  - Each student sees only their own group's document.
- **Before submission:** staff get nothing.
- **Submission:**
  - One-way unless staff **reopen** it.
  - Snapshots membership; reports, decisions and feedback score the snapshot.
- **After submission:**
  - Staff are read-only (document, log, replay, report).
  - Students keep edit access, but those edits are listed, not scored.
- **Students** never see scores, flags or replays, including their own.
- **Finalise** (staff, type "DELETE KEYSTROKES"): irreversible. Saves the report, deletes the keystroke log, makes the document read-only for everyone, and blocks reopening and membership changes.
- **Group documents:**
  - Created only by `group-create`; there are no personal documents.
  - Access comes from the group record: members write; staff are viewers after submission.
  - No role writes the documents collection through RBAC.

## Attribution invariants (do not break)
- **Applying an update:** `AppYjsRoom.onBinaryMessage` sets the verified user, delegates to the base class, and clears the user in `finally`. The update listener attaches lazily, once per Y.Doc, so it survives hibernation.
- **The log:** `yjs_update_log(id, user_id, update BLOB, inserted_chars, deleted_items, pasted, imported, offline, bytes, created_at)`. The raw update is the truth; the counts are a cache.
  - `imported`: the update carries an `imports` map entry.
  - `offline`: it arrived in a reconnect catch-up (sync step 2), so it's never counted as pasted.
- **Viewers:** their updates are dropped before apply, so they create no row.
- **Roles fail closed:** `resolveDocsYjsRole` denies on any lookup failure.
- **`GET /api/docs/:docId/log`:** verifies the JWT; staff only, after submission.
- **`POST /log/purge`:** reachable only from worker code (finalise and delete cascades).
- **`src/analysis/` stays pure:** it imports only `yjs` and its own files (enforced by `analysis-purity.test.ts`).

## Analysis (src/analysis)
- **Metrics:** typed, pasted, moved, offline and imported characters; surviving characters by type (prose, heading, list, table text, table numbers); deletions of own and others' text; text removed by others; days, sessions and active minutes; fastest typing; last-minute share; edits after submission.
- **Moves** (text deleted and put back) are credited character by character to whoever first wrote it.
- **Hypothetical share** (always labelled "Hypothetical"): surviving characters × type weight, discounted for pasted (0.5) and imported (0.25) text, plus revising credit (0.25) and removed-by-others credit (0.5). Teachers can edit every weight per assignment.
- **Flags:**
  - low share
  - last minute (relative to the assignment, and only for a student who stands out)
  - paste heavy
  - churn
  - single session
  - no activity
  - fast typing
- **Every flag** carries its rule, threshold, measured value and evidence, which links into the replay. UI wording: "Possible low contribution — review the evidence"; never "freeloader".
- **Calibration:** "Useful", "False alarm" and "Should have flagged" marks suggest thresholds once there are 5 per setting. Nothing changes until a teacher saves. The admin can calibrate department-wide.
- **Report cache:** keyed on the log cursor, the inputs and the engine version. A finalised group's report is frozen.

## Replay
- Plays one log row at a time, so typing appears letter by letter.
- At most 30 s at 1× (4× and 16× are faster).
- Scrubber, author timeline, "Colour by author".
- Streams the log in; deep link `/documents/:docId/replay?t=<ms>`.
- Staff only, after submission. It's rendered with the editor's own Tiptap extensions, bound to a mirror document.

## Integrations
- **Used:** auth · documents · AppYjsRoom · per-document roles · records, RBAC and actions · presence · `email/send` (server-side only) · testing.
- **Closed or not used:**
  - the browser integration proxy;
  - the file proxy;
  - AI;
  - cron, Stripe, LiveKit, messaging, canvas.
- **Do not reimplement:** auth, sync, Yjs persistence, presence, user lookup (`findUserIdByEmail`), RBAC the schema can express, email sending.

## Testing roles
- Jason (owner) is the only admin.
- Alice is a teacher, designated by Jason.
- Bob, Carol, Dave and Evelyn are students.
- The e2e group tests need a "Test fixture" section with Alice as teacher, created once by Jason on /admin.
- Admin-only success paths are verified by hand.
