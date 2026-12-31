# CLAUDE.md

Operating guide for Claude Code in this repository. For full product behavior, read `SITE-SPEC.md` (the accurate, current reference) — `README.md` is a lighter quick-start and is known to be partially outdated (see SITE-SPEC §15.3).

## 1. Project overview

A static web application (Arabic, RTL) that runs an oral exam competition end-to-end: participant registration, fair random draw of exam positions, live electronic grading by committees, result approval, and export (Excel/PDF certificates). Domain: Quran memorization competition, plus a separate "Diwan al-Hifadh" multi-stage certification track and a standalone trial/practice section.

- **No build step.** Pure HTML/CSS/vanilla JS served as-is by any static HTTP server (deployed on GitHub Pages). Opening `index.html` directly via `file://` does not work because of `fetch` calls.
- **No framework.** UI is built from template literals injected via `innerHTML`, with `escapeHtml` used for all user-supplied text.
- **Two operating modes**, chosen on the gateway screen:
  - **Cloud branch**: backed by Supabase (Postgres + Auth + Edge Functions). Shared across devices. Roles: admin, supervisor, sub-admin, committee chairman/member.
  - **Local branch**: `localStorage` only, single supervisor account, nothing sent to any server.
- All sensitive logic and authorization is enforced in the database (RLS + `SECURITY DEFINER` RPCs), not in frontend code.

## 2. Important files and responsibilities

| Path | Responsibility |
|---|---|
| `index.html` | All screens: gateway, local setup, cloud login, admin dashboard, committee UI, trial section. |
| `app.js` | All frontend logic and calculations: participants, draw generation, scoring, Diwan al-Hifadh stage logic, exports. Large, dense file (4000+ lines) — read the relevant section before editing rather than skimming the whole file. |
| `cloud.js` | Supabase integration layer. Exposes `window.CloudCompetition` (annual competition) and `window.DiwanCompetition` (Diwan al-Hifadh). All RPC calls, auth, sync/polling live here. |
| `styles.css` | Full design system: CSS variables, light/dark mode, responsive layout, PDF template styles. |
| `supabase/` | SQL migrations (45 files), run in a strict order — each file often redefines functions from a prior file. The full order isn't fully enumerated anywhere (README's setup list only covers 15 of the 45 files); check file dependencies/git history when order isn't obvious. Also `supabase/functions/` (Edge Functions: `auto-backup`, `password-reset`). |
| `tests/` | Dependency-free Node tests (`node tests/<name>.test.js`) covering scoring, level matching, Diwan stage logic, sync/race conditions, etc. |
| `data/quran.json` (+ `quran-data.js`, `quran-lines*.json/js`) | Quran text and per-line layout data, lazy-loaded and cached client-side. |
| `vendor/quran-madina-html/` | Renders the mushaf page as text during live grading (Madina 1405H layout, its font and per-juz data, loaded on demand). Replaced the 604 page images (removed 2026-12-16). |
| `vendor/` | Locally vendored third-party libraries (Supabase JS client, Lucide icons, SheetJS/xlsx, jsPDF, html2canvas) — no CDN, so the app works offline. |

## 3. Development rules

- Preserve the existing architecture (static files, vanilla JS, template-literal rendering, Supabase RPC pattern) unless there's a strong, explicit reason to change it — ask first if a change would be architectural.
- Before adding a new function/helper, check `app.js`/`cloud.js` for an existing one that does the same thing (e.g. `escapeHtml`, `secureShuffle`, `queueStateSave`, `resolveParticipantCommittee`) and reuse it.
- Avoid unnecessary rewrites or refactors of working code that isn't part of the requested change.
- The app must keep working as plain static files servable by any basic HTTP server — don't introduce anything that requires a build/bundle step.
- Do not introduce a build system (bundler, transpiler, package-manager-driven build) unless the user explicitly asks for one.
- Do not replace `vendor/` libraries with CDN-hosted equivalents — the app must keep working offline.
- Bump the `?v=` query string on changed `<script>`/`<link>` tags in `index.html` when editing `app.js`/`cloud.js`/`styles.css`, so browsers don't serve a stale cached copy.

## 4. Supabase / database rules

- `supabase/*.sql` migrations run in a specific order — never reorder or skip existing files. README's setup list only enumerates 15 of the 45 files and is known to be outdated, so don't treat it as a complete reference; when order isn't obvious, check function dependencies or git history. Add new changes as a new migration file, not by editing an already-applied one.
- Any database change must go through a proper new SQL migration file — do not describe schema/RPC changes as something to apply ad hoc in the Supabase SQL editor without a corresponding file in the repo.
- Never expose a `service_role` key or any other secret in frontend code (`app.js`, `cloud.js`, `index.html`, `supabase-config.js`). Only the public `anon` key belongs in frontend config; `service_role` usage is confined to Edge Functions.
- Preserve Row Level Security and the `SECURITY DEFINER` RPC authorization pattern — all access control must stay enforced in the database, not reintroduced as a frontend-only check.
- When touching authentication, roles, RPC functions, or permission flags (`can_edit_final`, `can_delete_data`, `can_transfer_participant`, `can_self_draw`, etc.), explicitly reason through the security implications (e.g. NULL-safe role checks per SITE-SPEC §11.2, gender-based data filtering done server-side, rate-limiting/lockout behavior) before finalizing the change.
- When redefining an existing SQL function in a new migration, copy all its fields/logic from the latest actual version, not from an intermediate one — this has caused real regressions before (SITE-SPEC §5.6).

## 5. Testing and verification

- After changes to scoring, level-matching, import, sync, or Diwan al-Hifadh stage logic, run the relevant Node tests (or the full suite) from `tests/`, e.g.:
  ```bash
  node tests/scoring.test.js
  node tests/level-catalog.test.js
  ```
- Consider regressions in both cloud mode (Supabase-backed) and local mode (`localStorage`-backed) when a change touches shared logic in `app.js` — the two modes share most UI/calculation code but diverge in persistence.
- Run `git diff` (or review changed files) before declaring a task complete, to confirm the change matches what was intended and nothing unrelated was touched.
- Do not claim something works, is fixed, or is tested unless it was actually run/verified in this session — state clearly when something was not verified (e.g. no live Supabase project or browser available).

## 6. Project documentation

- `SITE-SPEC.md` is the accurate, detailed source of truth for product behavior (written from the actual code, dated 2026-09-19) — treat it as the spec, not just background reading.
- Do not silently contradict `SITE-SPEC.md` when implementing a change.
- If an implementation change would conflict with what `SITE-SPEC.md` describes, point out the conflict to the user before making the behavioral change, rather than deciding unilaterally which one is "right."

## 7. Persistent learning memory

- `.claude/memory/shared-lessons.md` holds verified lessons that apply broadly, across the main Claude session and all current and future project subagents. Before substantial work, the main Claude session should read this file and apply relevant lessons.
- Every project subagent should apply lessons from `.claude/memory/shared-lessons.md`. Lessons specific to one subagent's role (e.g. testing/verification) stay in that agent's own file, such as `.claude/memory/tester-lessons.md`, not in the shared file.
- Only the main agent writes to any memory/lessons file. Subagents must not write persistent memory themselves — they may only *propose* a lesson in their returned report, tagged for the shared file or their own role file as appropriate.
- The main agent must independently verify a proposed lesson against the actual repo/filesystem/code before persisting it. Never persist a lesson based only on an assumption or an unverified claim, whether from a subagent or a user.

## 8. Subagent orchestration

- The user should interact primarily with the main Claude session, not manually orchestrate
  subagents one by one.
- For substantial tasks, the main Claude session decides which subagents (`architect`,
  `developer`, `security-reviewer`, `tester`, etc.) are needed and runs them automatically.
  Typical flow:
  - `architect` for non-trivial planning or cross-layer changes.
  - `developer` for implementing an already-approved plan.
  - `security-reviewer` for auth/RLS/RPC/security-sensitive changes.
  - `tester` for behavioral verification and regression checks.
- Skip unnecessary agents for small, obvious changes — orchestration overhead should match task
  size.
- Do not make the user manually trigger each agent unless they explicitly ask to.
- Only surface subagent-level detail to the user when:
  1. a real product/architecture decision needs user input,
  2. a security issue needs approval/action,
  3. implementation conflicts with the approved plan,
  4. tests fail or results are ambiguous.
- For normal work, return one consolidated summary to the user covering: what was understood,
  what was changed, security status, test status, files changed, and whether it is ready to
  commit.
- Stop before commit/push unless the user explicitly asks to commit/push in that turn.
- This section does not override any existing agent-specific rule or the persistent-memory rules
  in §7 — all existing agent rules and memory rules stay in force.

## 9. Git safety

- Do not commit or push unless explicitly asked to in that turn.
- Do not discard or revert unrelated existing changes (staged, unstaged, or untracked) while working on a task.
- Avoid destructive Git commands (`reset --hard`, `checkout --`/`restore` over uncommitted work, `clean -f`, force-push, branch deletion) unless explicitly approved for that specific action.

## 10. Owner decisions (settled — do not re-ask)

Recorded 2026-12-16 from the owner's answers during the full-site review.

- **Ungraded students in results:** after a cycle ends the owner gives every student who was not examined a score of 0. Showing them as 0 in the results export is acceptable; an "exclude ungraded" option is a nice-to-have only.
- **Diwan data scoping:** Diwan students must reach only the committees of their own gender. Female committees receive female students; male committees receiving female data is a bug (must be filtered server-side in `diwan_committee_load_state`).
- **Diwan is for both genders.** Only females are active today; males have no rules or students yet. Build every Diwan feature gender-aware from the start.
- **Male Diwan serial format:** `ذ/<student number>/2027`, numbered in order starting at `001` (female format stays `ث/...`).
- **Transfer modal:** offering committees of the other gender when transferring a student is a serious bug. Only same-gender committees may appear.
- **Positions crossing surahs** are allowed, but every drawn position must be complete (never cut short).
- **Diwan exams require an open round.** Starting a Diwan exam with no open round must be blocked.
- **Testing accounts:** testing as admin is enough; sub-admin and supervisor accounts do not need separate test passes.

Added 2026-12-16 (owner's answers to the round-2 report):

- **One device per committee code.** A new login with the same code and role logs the old device out (server: `committee_login` in `round2-gender-round-device-reopen.sql`); the old device shows a clear message. Do not switch to "refuse the second login".
- **Exam timer** has four clear states (ready 20 / counting / paused / time up). Pause keeps the second, resume continues, "من جديد" restarts at 20, "انتهى الوقت" stops and rings the bell. The bell icon rings only.
- **Chair approval** offers two choices: adopt my own marks, or review the differences and pick mine or the member's per error. Position change is a chair-only action and never counts as a difference.
- **Correcting an approved grade:** admin, supervisor and sub-admin (own gender) can return an approved annual exam to its committee as a draft (`staff_reopen_exam_session`); the committee fixes it and approves again. The old score is kept in the revisions log. Diwan reopen is not built yet (stage promotion must be undone safely first).
- **Speed:** the owner prioritises load time. Fonts are local only (no Google Fonts), logos are served as WebP.
- **Mushaf as text, no images** (2026-12-16): the exam shows the page as text (`vendor/quran-madina-html`, Madina 1405H layout, same pages and lines as the former images on 601 of 604 pages). The 604 page images were removed; do not bring them back.
- **Formal Arabic on the site** (settled, repeated many times): every text added to the UI or to server messages is in proper فصحى, never dialect. Dialect is only for chat with the owner.
- **Database changes** are applied by the `Apply database migrations` workflow (newly added `supabase/*.sql` on main) using the repo secret `SUPABASE_ACCESS_TOKEN`; the owner never pastes SQL by hand.

Added 2026-12-16 (positions):

- **Never drawn:** the Fatiha and the first five verses of al-Baqara (`EXCLUDED_POSITION_VERSES`). Applies to the competition, Diwan and the trial section (they share `candidates`).
- **Juz Amma (30):** a short surah is never split; it is drawn whole or not at all. The owner said "4–5 lines or less"; the team proposed applying it to every surah of 9 lines or fewer (one position), because the 5-line limit left half-surah starts in القارعة/الليل/العلق; the owner confirmed the 9-line limit on 2026-12-17 (`SHORT_SURAH_MAX_LINES=9`). Positions in juz 30 are split optimally (`splitJuzAmma`) so they start at surah starts, 5–12 lines each, no verse left out.
- **Exam screen must work on phone, iPad and laptop.** Check every position change on all three.

Added 2026-12-17 (draw fairness):

- **One draw rule for the competition and Diwan** (`drawSmartPositions`): fully automatic, no human choice. The juz stays random among the student's juz; inside it the least-repeated position is taken (same center+level+gender avoided first, then same level+gender, then same level, then everyone; ties random). The juz changes only when all its positions already went to the same level and gender. Position changes (admin and committee chair) follow the same rule. The trial section stays plain random. The owner's principle: fairness means everything is automatic and by chance; popularity of a juz does not matter.
- **Drawing is done by the admin** in practice; simultaneous draws from several devices are not a concern.


Added 2026-12-31 (exam screen design):

- **Exam screen controls:** the owner approved the compact footer (التالي filled, السابق secondary, اعتماد العلامة النهائية outlined, 40px high), the error counters as tinted "− count +" cards with one colour per type (the whole card still adds an error), and «تغيير الموضع» as a small pill sized to its content. The mushaf side of the exam screen stays as it is.
- **Verse highlight** must survive the library's hover reset (`background-color … !important` on the highlight rule).
