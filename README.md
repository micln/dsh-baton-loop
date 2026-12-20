# dsh-baton-loop (Baton)

**Your super workbench. Why should it be only a chat box?**

A durable event bus, GitHub-style issues with a comment stream, and explicit wake decisions for your DeepSeek Harness agents. A requirement is a relay baton: hand it to an agent, take it back for acceptance.

Project storage under `.baton/` is the default runtime path: versioned state files are authoritative, individual writes are locked and atomic, and a failed write is reported without overwriting the last valid snapshot. Automated tests cover the state, recovery and migration paths; real-host verification and an actual offline migration of your legacy data still depend on your environment (see Status).

English | [中文](README.zh.md)

DSH already knows how to run an agent in a session. It does not know *what* should wake an agent and *who* is waiting for the result. This plugin adds that middle layer:

- **Ingress never wakes anything.** A webhook, a script, or a human comment becomes a bus event and stops there.
- **A consumer decides.** Rules and the issue's own session decide whether an event wakes an agent, in which session, and with which preset. Every decision — including the ones that wake nobody — is recorded.
- **Issues outlive sessions.** An issue collects comments from humans and agents in one ordered stream; tasks are the dispatches that try to move it forward.

## What you get

| Surface | What it does |
|---|---|
| `baton_issue_create` | Open an issue: title, body, labels, **acceptance criteria**, optional primary session, optional project, optional `assignee`, optional `worktree` boolean. A non-empty (after trimming) assignee adds an `issue.assigned` event after creation, so the issue leaves the pool, queues for that bot/preset and wakes it; a blank or omitted assignee keeps the old pool behaviour. `worktree: true` creates a dedicated git worktree at start, `worktree: false` works on the current branch, and omitting it follows the project `worktreeMode` setting. |
| `baton_issue_comment` | Comment on an issue, optionally changing state, labels, or assignee. |
| `baton_issue_get` / `baton_issue_list` | Read one issue (worktree, lead session, workspace, stage definitions and a cursor-pageable comment stream), or list issues by project, state or label. |
| `baton_issue_submit` / `baton_issue_review` / `baton_issue_block` | Submit for acceptance with evidence, accept or reject, report a block. |
| `baton_progress_update` | Record an issue's progress: what was tried, what blocks it, what comes next (plus optional notes). Wakes nobody and changes no state; `baton_issue_get` reads it back. |
| `baton_task_dispatch` | Dispatch a task to a reused session, or open a fresh one on an agent preset or as a bot (a bot id keeps the default preset and applies the bot's prompt and tool policy). |
| `baton_task_complete` | Close a task; completion returns to the session that dispatched it. |
| `baton_bus_emit` / `baton_bus_tail` | Emit an external/custom event onto the bus / read the newest events. Built-in lifecycle event types are refused here; use the matching issue/task tools so gates, evidence and provenance are enforced. |
| Issue board | A full page in the shell (`main` panel) reached from a sidebar row: issue list, comment stream, comment box and wake decisions. |
| HTTP ingress | `POST /workbench/ingress/generic` and `POST /workbench/ingress/github` (optional HMAC; GitHub signs with `x-hub-signature-256`; request body capped at 256 KiB, larger gets 413). |
| MCP endpoint | `POST /mcp` (streamable HTTP MCP, Bearer token, off by default; MCP tool names are unprefixed — see [`docs/MCP.md`](docs/MCP.md)). |

The panel, HTTP ingress and MCP endpoint need a host with a web server (the `web` and `desktop` profiles). In a headless profile the bus, the tools, and the storage still work — the plugin is built to install anywhere and degrade quietly.

The issue tools follow the live state machine: `pool`, `ready`, `in_progress`, `blocked`, `awaiting_acceptance`, `accepted`, `closed`. `baton_issue_list` and `baton_issue_comment` also accept the legacy aliases `open` (→ `pool`) and `done` (→ `accepted`); stored states are always the current names. `baton_issue_unblock` resets the issue's automatic wake budget just like unblocking in the panel.

The board is a shell page, not a floating drawer: it registers a `main` panel and a `sidebar.panellist` row under the same id, so clicking the row opens it in the centre column next to the shipped Plugins page. Add `?wbdebug=1` to the app URL to trace where the client half stopped.

### Projects

An issue belongs to the project (DSH workspace) it was filed for: the tool resolves the session cwd against the workspace registry and selects the deepest owning workspace. In the panel, choose the workspace explicitly; the follow-up session starts there. An unregistered directory can also form its own project bucket.

Sessions follow their project in the sidebar too. The host only groups a session it was told about at creation time, so the board attaches the sessions it starts, and sweeps older ones, to the workspace that owns their working directory. Attachments are exact-path matches: a session started in a subdirectory is left alone rather than registering that subdirectory as a new workspace. It runs in small batches after boot (`workspaceSyncBatch`) and repeats every `workspaceSyncMs`, so a machine that already owes hundreds of attachments fills them in over a few minutes instead of all at once.

The board keeps project switching at the right end of the same toolbar as the state
filters: your three most recently used projects stay pinned as one-click chips, and
hovering the project control opens the full list (`全部项目 · 7`, `dsh-suite · 3`,
`未归属 · 2`) so a single click switches. Both the panel
(`listIssues(limit, workspace)`, `workspaces()`) and `baton_issue_list({ workspace })` filter
on it. `baton_issue_create({ workspace })` files an issue under another project on purpose.
The selected project is remembered across reloads, so rows keep hiding the redundant
label instead of silently falling back to "all projects".

### Project data and sharing

The integration stores versioned JSON records under each project: `.baton/issues/<id>.json` and `.baton/tasks/<id>.json` hold current business state; `.baton/events/<id>.json` holds event history; `.baton/settings.json` holds project overrides. The state files, not event history, are authoritative. Shared events are not replayed to reconstruct state or wake agents, and external edits do not invent events. Event identities are distinct from machine-local bus sequence numbers.

Project data can be exchanged through Git, but Git is not a coordination service. Partial synchronization of related state and event files is unsafe; review and synchronize project data together. The intended runtime rereads external additions and changes and applies state rules; deletion stops tracking and scheduling new work, without terminating existing sessions. Invalid JSON or conflict markers must be reported without overwriting the last valid snapshot; execution must stop where valid state cannot be established. Resolve Git conflicts manually. Locking, backups, atomic replacement and verification apply to individual files, not a transaction across files. Locks only coordinate cooperating writers: an editor or Git can race between a check and replacement. Pause project writers during manual edits and Git operations; a failed operation can leave partial changes requiring inspection and recovery.

Project-file updates can leave backups inside `.baton/`, including previous sensitive content; lock and temporary files can also appear there. Migrated historical events may retain paths from the old machine in their payload or subject. Review project files for privacy before sharing them through Git, and, as appropriate, ignore backups, locks and temporary files without deleting data needed for recovery.

Complete host sessions, local cursors, leases, deduplication and other runtime state stay on the machine; sharing project files does not transfer a session or coordinate multiple machines. Session-origin labels may include `user@hostname#agentName`, can be exposed by Git, and are not security identities. If a referenced session is unavailable, inspect its origin and follow the existing recovery policy; do not assume a replacement session is created.

### Migration

Migration from the old local store and `.agents/baton-loop.json` is intended as a one-time offline operation, not automatic startup conversion or long-term dual-format support. **Integration and migration remain under review; do not treat these steps as a verified production migration.** Stop all old and new writers and Git synchronization before planning or applying. Old versions do not honor the locks or cutover marker; do not restart them after cutover. Preserve the old data, establish ownership, and check counts, content and associations. Global bots, global settings and machine-local runtime state stay in the original domain.

Legacy domains (`baton`, `workbench`) are imported once, offline, by the lean script `migrate-lean.mjs` (stop every DSH instance that loads the plugin first). Records that cannot be attributed to the chosen project (other projects, tasks without an issue, unattributable events) are skipped and counted, not forced through; on conflicting issue ids the newer `updatedAt` wins. Sources are copied to `<source>.pre-project-<timestamp>` before writing; existing project files are never overwritten.

```sh
node migrate-lean.mjs --project <abs-project> --source <abs-domain-dir> [--source <abs-domain-dir> ...] --domain <abs-host-baton-domain-dir>   # dry-run
# repeat with --apply to write .baton/{issues,tasks,events} and the cutover marker (meta/projectStorageV1) in --domain
```

The older strict `migration.js` / `strict-import.js` are unfinished drafts: they are not used and are not included in the npm package. `migrate-lean.mjs` is included.

## The panel, in one minute

The sidebar row sits with the other global pages. The title, tabs and actions share one compact header, wrapping when space is tight. The interface uses a calm neutral palette that follows the shell's light or dark theme: segmented tab navigation, rounded fields with one shared focus ring, an accent edge on the selected row, and card-based settings. Opening the Bots tab selects the first enabled bot; "Disable this bot" is a switch. The issue page is split in two:

- **Left: the issue list.** The first line belongs to the title alone (two lines max). The second line starts with the follow-up agent's avatar — or, for an unassigned issue, an assignment control that only appears on hover or keyboard focus — followed by state, comment/wake counts and labels. The issue id and assignment controls stay hidden until the row is hovered or focused; the id appears at the end of the second line and only highlights when pointed at. Touch devices show the controls permanently. The segmented control on top filters by state and shows how many issues sit in each state (every state except *Accepted*); the recent-project chips and the hover-to-open project menu sit at the right end of the same row. Once a project is selected, rows drop the redundant project label.
- **The "Needs me" filter is a cross-state to-do list.** It collects everything waiting on you — issues to accept, blocked issues that need a human (a block the agent marked `needs: 'agent'` stays out), in-progress issues whose follow-up session is gone, idle, or was never bound, and any issue whose session is blocked on a question or an approval. Rows in that list also say *session ended*, *session idle*, *no worker session* or *waiting on you*, so a requirement that stopped moving is visible without opening it. The waiting state comes from the shell's own pending-interaction registry, so it follows the same source the chat page answers from.
- **Right: the selected issue.** A header keeps state, owner and the bound session; wake count, labels, stage, worktree, CI, assignment and *End requirement* sit behind the *More* toggle on its right and open when needed. The body is rendered as Markdown; one activity timeline merges comments (human comments are blue, agent comments green) with wake decisions in time order; a compact one-line comment box is pinned to the bottom, so a long body never pushes it away. The comment box stays white and quiet: focus it and the hint and send button unfold; type more and the box grows to a cap. Enter sends, Shift+Enter adds a line.
- **Session ids are links, not raw ids.** Wherever the detail refers to a session — the bound worker, a decision target, an agent comment — it shows that session's title and opens it in the main view on click. Agent activity also names the bot that wrote it ("steward"), and your own comments read "you" instead of a duplicated "human human".
- **The way back sits in the conversation itself.** When a session is bound to a requirement (its follower or its creator), the conversation header shows a highlighted "Back to requirement #NNNNN" chip (the requirement's five-digit code); one click re-opens the workbench on that requirement. An unbound conversation shows nothing, and a host without the optional layout service still records the jump for the next open.
- **The acceptance card is the one thing that must stand out.** It is a soft amber card marked "Needs you" and replaces the comment box while acceptance is pending. Accept is available without a note; entering a note also reveals Reject. Enter rejects with the note, and Shift+Enter adds a line. An acceptance note is stored on the requirement as `acceptedNote` and shown as the acceptance note in the detail; it travels with the verdict, so it adds no extra comment and wakes no session.
- **Search, keyboard and density.** The toolbar starts with a search box (title, body, project, owner, labels); the `⋯` view menu at the right end switches between comfortable and compact row density. `/` focuses search, `j`/`k` move through the visible list, `Enter` reopens the current issue, and `Esc` inside the search box clears and blurs it. Shortcuts stay out of inputs, selects and contenteditable fields.
- **"Needs me" rows can be finished in place.** In that filter only, an issue awaiting acceptance shows *Accept* and a blocked issue shows *Unblock*; one click calls `remote.reviewIssue` / `remote.unblockIssue` without opening the detail. A session blocked on an answer shows *Open the session* and jumps straight to the conversation — the answer itself stays in the chat composer, where it belongs. Other filters do not show these buttons.
- **Loop facts sit in the detail.** The header's *More* panel shows the stage (position, round / limit, time in the stage), the worktree branch (click copies the path; no open-folder button) and the latest CI result (passed / failed / running / no result yet, linking to the check). A row whose CI failed carries a red *CI failed* pill. Below the body: the stage track with each upstream stage's output folded; a **Progress** block (tried / stuck on / next / notes and the last send-back note; folded by default and opened automatically when there is a blocker or a send-back) that is read-only — agents write it with `baton_progress_update`; and **CI and pull requests** (the failing check first, in the danger tone, every PR with open / merged / closed). A blocked detail says whether the block needs you or the agent can clear it.
- **Stage gates and machine review on the acceptance card.** At a human stage gate the card reads *Stage gate: <stage>* and *Stage release, not acceptance*, and its buttons are *Release stage* / *Send back to this stage* (still `remote.reviewIssue`; the host routes it to the gate). The requirement's criteria are not shown there, because they are checked at the final acceptance. When `autoReviewer` reviewed a submission, the card shows the reviewer's verdict and note, and *Pre-review passed, your final call* when it passed.
- **Drafts survive.** Comment text and acceptance notes are stored per issue in `dsh-baton-loop:drafts:v1` (at most 40 entries, 4000 characters each), so switching issues or reloading keeps them; sending or rejecting clears the field.
- **Routine wakes start folded.** Adjacent non-suppressed wake decisions (any tier) merge into one "auto-wakes × N · #first–#last" row that starts collapsed and expands to the individual events; a single event folds too. Suppressed decisions stay on their own always-visible rows, and comments stay visible.

The line between the panes is draggable: drag it to resize the list (both panes keep a 240px floor), double-click it or focus it and press `Home` to go back to the default width. The width is remembered on this machine. `←` / `→` move it 24px at a time, `End` takes it to the widest.

**Pick up where you left off.** If the workbench was the visible page, it reopens after a reload or DSH restart. The selected project, issue, tab, state filter and search text are remembered locally, as are drafts, density and pane width. Switching to a conversation or another page clears the workbench's last-view preference. On wide windows, clicking the workbench's sidebar entry collapses an expanded sidebar, and the collapsed state is remembered. The shell's automatic collapse in narrow windows is not recorded as a preference.

**Two relation views.** The **Relations** tab documents the machine instead of counting history. *State model* defines the seven requirement states and five subtask states (what each one means, which are terminal or reserved), draws the lifecycles, and lists the 13 designed requirement moves and 3 subtask moves with the event and condition behind each. *Event model* draws the pipeline (triggers → write/state projection → local bus → consumers), defines all 19 event types, and shows an events × triggers/consumers matrix plus the five triggers and five consumers. The definitions live in the host (`policy.js`, `issue.js`, `flows.js`), so the page cannot drift from behaviour. `flows.js` already takes the project key and reports `source`, which is the seam for a future per-project override.

## An issue's journey

Create an issue (pool) → assign it to a bot (ready, queued by capacity) → the bot works in a dedicated session (in progress, optionally development or testing) → submit for human acceptance → accept or reject (back to in progress) → continue toward merge or release after acceptance. Submitting ends the follow-up session; **acceptance only changes state and wakes nobody**, while a rejection brings that session back to keep working. Acceptance is not a dead end: commenting on an accepted issue, or dispatching another task for it, reopens the issue as in progress, so the board never says "accepted" while a session is still working or waiting for your answer. A note written by an agent does not reopen it.

**Recovery after interruption.** The workbench periodically checks stalled in-progress issues and dispatched tasks, and tries to continue in the original session rather than creating another. Already queued messages are woken first. The original session and its preset must still be available; older records without a reliable session binding, or repeated failures, require human attention. If a fresh task dispatch cannot open its session (for example the preset mount fails and the half-made session is rolled back), the task is marked failed with the reason and its dispatcher is notified instead of retrying on the bus; an uncertain delivery still keeps retrying. When the original session of a queued task no longer exists (`resume` reports it missing), the first sweep marks the task failed with a reason asking for manual redispatch (and blocks its issue), without spending `maxTaskAttempts`. When the retry limit is reached the issue is blocked with the reason `自动续跑已达 N 次，需人工处理` (`recovery gave up after N attempts`), so it stops holding a concurrency slot; unblocking it once the session is fixed hands out a fresh budget. Quiet hours suspend this recovery entirely: no wake is requested and no attempt is spent, so an issue is not blocked for wakes that never happened. Session messages and workbench records cannot be committed atomically, so execution exactly once cannot be guaranteed after an abrupt exit. Check the original session before intervening.

**Progress records.** Every issue has one progress record (what was tried, what blocks it, what comes next, plus optional notes), stored in the issue's state file. Agents write it with `baton_progress_update` at key points and read it with `baton_issue_get`; writing progress wakes no session and never changes the issue's state. Recovery, rejection, unblock and task-recovery wakes include a "last progress" section when a record exists; a rejection's review note is kept separately as the latest rejection note (only the newest is kept). Each field has a length limit and is truncated beyond it. Details: [docs/PROGRESS.md](docs/PROGRESS.md).

See [the issue journey](../docs/workbench-user-journey.md) for details and the tool list.

Two things that are not obvious from the layout:

- **A comment is what wakes an agent — and it never starts one.** If the issue has a bound session, a comment wakes that session. A comment or review written from that same session (an agent calling `baton_issue_comment` / `baton_issue_review` on its own issue) is recorded but wakes nobody — the bus recognises the caller and suppresses the self-trigger. If it has none, the comment is recorded and the bus logs an *unrouted* decision — visible in the same activity timeline, so nothing silently disappears. Posting a comment also never promotes other requirements: it cannot claim a pooled issue, start a queued one, or revive a stalled session.
- **The requirement text is editable in place.** Click the body to rewrite it; `⌘/Ctrl+Enter` saves, `Esc` cancels, and links inside the text still open instead of starting an edit. The save is an `issue.updated` event: it shows up in the activity timeline, changes no workflow state, and wakes nobody. An empty body is a valid edit; the title is never touched from here.
- **Issues are opened two ways: a human uses "＋ 新建需求" in the top bar, an agent calls `baton_issue_create`.** The panel opens a right-side drawer that asks for a title, a body and a **workspace** (required), plus an "agent to follow up" picker: the default *automatic assignment* hands the issue to an available agent, *no agent* leaves it in the pool until you assign it, and naming a bot queues it for work when capacity is available. The **Create a git worktree** checkbox starts checked/unchecked from the selected workspace's effective `worktreeMode`; unticking it keeps this requirement on the current branch, ticking it creates its own worktree and branch even when the project default is off. On an empty panel the card explains the three steps and copies a ready-to-paste prompt, so a fresh install has an obvious next move.

### Acceptance criteria and evidence

A requirement can carry **acceptance criteria** — what has to be true and how to judge it. Each one is a line of text plus an optional command:

- a criterion **with a command** is judged by evidence that ran that same command (compared after trimming) with exit code 0;
- one **without a command** is self-reported by the submitter and confirmed by the reviewer.

`baton_issue_create({ criteria: [{ text, command }] })` sets them; the panel's new-issue drawer takes one per line as `text :: command`, and the detail pane edits the same list. Adding, renaming or removing criteria clears the previous evidence: proof for the old wording cannot support the new one. Criteria are frozen while the requirement waits for a verdict — reject first if they were wrong.

Only the requirement's **lead session** (`leadSessionId`) may call `baton_issue_submit`; a delegated session reports its result to its dispatcher with `baton_task_complete` instead. A refused submit writes no event and changes no state, so a delegate cannot flip the requirement to awaiting acceptance while the lead is still verifying or merging.

`baton_issue_submit` must carry one evidence row per criterion:

```json
[{ "criterionId": "crit-1", "command": "npm test", "exitCode": 0, "digest": "sha256:…" },
 { "criterionId": "crit-2", "verdict": "pass", "note": "README section added" }]
```

A submission is refused, naming the missing or failing criteria, when a command criterion has no zero-exit-code evidence for its own command or a manual one has no verdict; acceptance is refused for the same gaps. Evidence for a different command counts as missing evidence for that criterion — it neither passes it nor marks it failed. A requirement with no criteria keeps the old evidence-free path, so existing data and workflows are unaffected.

**Acceptance is independent.** The session that did the work (or submitted it) cannot accept its own requirement; another agent, or a human from the panel, has to. A human who has read the gap can still accept anyway from the panel: that records `acceptanceOverride` on the requirement instead of pretending the evidence was complete.

**A review note rides on the verdict.** An acceptance note is stored as `acceptedNote` (shown in the detail); a rejection note stays in the progress record's rejection note. The note travels with `issue.reviewed`, so no extra `issue.commented` event is written and the follower is not woken twice.

Evidence is a **structured self-report**: the workbench records which command supposedly ran and with what exit code, but it cannot prove the command really ran. Treat it as a reviewer's checklist, not a trusted execution trace; the recorded command is what makes a re-run possible.

### Automatic review

With `autoReviewer: verifier` (global, or per project in `.baton/settings.json`; off by default), every time a requirement reaches awaiting acceptance the workbench opens a **fresh session** for that bot. Its wake message carries the criteria and the submitted evidence and asks it to re-check each one, re-run the commands, then call `baton_issue_review`. One submission is reviewed once.

- `humanFinalAcceptance` (default `true`): the reviewer's accept is only recorded as a machine pre-review (`machineReview` on the requirement) and the requirement keeps waiting for a human; with `false` the reviewer's accept finishes it. A reviewer rejection reopens the work and wakes the follower, as before.
- `reviewerDifferentModel` (default `false`): when on, a reviewer whose effective model equals the follower's — or when either side is unknown — is not sent; a diagnostic is recorded and (if subscribed) a human is notified. A bot with its own model runs the review session on that model.
- Review sessions obey the concurrent-wake cap, the per-requirement wake budget and quiet hours, and end after their verdict. All three are edited in the Settings tab (reviewer: a bot dropdown with *Off*).

### Notifications and block triage

Each `notify.outbound` entry is `{ url, secret?, events?, format? }`. Without `events` only `task.completed` is sent (unchanged). Subscribable: `issue.blocked`, `issue.submitted`, `issue.machine_reviewed` (reviewer verdicts), `issue.review_skipped` (reviewer not sent), `issue.ci` (first CI failure of a commit), `issue.pr_merged`, `task.failed`, `task.completed`. `format: dingtalk` posts a DingTalk custom-robot markdown message (title, state, reason, project) and signs it (`timestamp` + `sign`) when a `secret` is set; `secret` accepts `env:NAME`. A failed POST is a diagnostic only: no retry, the bus keeps moving.

`baton_issue_block` takes `needs: 'agent'` for a block the agent resolves itself (waiting for a subtask) — no notification; the default `human` notifies. Automatic stops (relive or wake budget spent, failed starts, failed subtasks) count as `human`. Details: [docs/REVIEW-NOTIFY.md](docs/REVIEW-NOTIFY.md).

## Multi-stage requirements (optional, per project)

Without `.baton/stages.json` nothing changes. With it, a project splits every requirement into stages, e.g. review → design → dev → QA:

```json
{ "version": 1, "stages": [
  { "id": "review", "label": "Requirement review", "gate": "reviewer", "reviewer": "verifier", "maxRounds": 3 },
  { "id": "design", "label": "Technical design", "gate": "human", "maxRounds": 2, "timeoutMs": 86400000 },
  { "id": "dev", "label": "Development", "bot": "coder", "maxRounds": 5, "criteria": [{ "text": "tests pass", "command": "npm test" }] }
] }
```

A requirement enters the first stage when it starts (the dev/test `phase` is then unused). The first stage's `bot` also applies **before** start: if the requirement's current owner differs, it is reassigned to that bot first; a missing first-stage bot blocks the requirement for a human. The agent finishes a stage with `baton_stage_advance({ issueId, output, evidence? })`: stage criteria are checked then, and the output is handed to every later stage. Gate `none` moves on at once; `reviewer` opens a fresh reviewer session (the auto-review path) whose accept moves on and whose reject keeps the stage and costs a round; `human` waits in awaiting acceptance until someone accepts or rejects it in the panel. A next stage with another `bot` goes back to the queue, which opens that bot's session with the stage brief and the nearest upstream stage's full output (older stages are summarised with a `baton_issue_get` pointer); the previous session retires. The last stage finishes with `baton_issue_submit` (requirement criteria plus the last stage's criteria) and the normal acceptance follows. Going past `maxRounds` (gate rejections, automatic continuations) or staying longer than `timeoutMs` blocks the requirement for a human (notified as usual; quiet hours neither count nor escalate). An invalid file is reported and the project runs without stages.

The panel edits the same file: **Settings → project layer → Stage pipeline** draws structured stage cards (id / label / bot / gate / reviewer / round limit / timeout and criteria rows) with add / remove / move buttons, shows parser errors inline, and falls back to the raw text box when the file is invalid. The requirement detail shows the current stage's bot, its criteria and the next hop; the Relations tab renders the project's stage pipeline and the designed stage moves. A host that predates these RPCs asks for a DSH restart instead of showing an empty editor. Details: [`docs/STAGES.md`](docs/STAGES.md).

## CI / PR linking and the CI gate (optional gate)

GitHub (`pull_request`, `check_suite`, `check_run`, `workflow_run`, `status`) and generic CI deliveries (`{ "kind": "ci", "conclusion": "failure", "branch": "…", "sha": "…", "url": "…", "name": "…" }` or `{ "kind": "pr", "url": "…", "state": "merged" }`) arriving at the HTTP ingress are linked to a requirement by, in order: an explicit `issueId`, a branch named `baton/<issueId>`, a branch / commit / PR already linked to one requirement, or the requirement id written in the PR title, body or branch. Unmatched deliveries only leave a diagnostic. The requirement records `links.prs` and a per-commit `ci` roll-up (any failure fails, all success passes); the state never changes. The first failure of a commit while the requirement is in progress or awaiting acceptance wakes the follow-up session once, naming the failing check and its link; success never wakes. `baton_issue_link` lets an agent register the PR it opened. With `requireCiPass: true` (project or global, off by default, a checkbox in the Settings tab) submitting and accepting need a green latest CI result; the panel's override still passes. `issue.ci` (failures) and `issue.pr_merged` are subscribable notices. Webhook events to tick, payload shapes and gate wording: [`docs/CI-LINK.md`](docs/CI-LINK.md).

## MR linking (comments and new-commit review)

GitHub webhooks for `issue_comment` (pull-request comments only), `pull_request_review_comment`, `pull_request_review`, and `pull_request` (`opened` / `reopened` / `synchronize`) link back to the requirement: MR comments are appended as `issue.commented` and wake the follower (an accepted requirement reopens), and new PR commits open a fresh read-only code-review session for `mrReviewer` (off by default; set it to a bot id in the profile, project settings or the Settings tab; independent of `autoReviewer`). Generic senders can post `{ "kind": "mr_comment", … }` or `{ "kind": "pr", "action": "synchronize", … }` payloads; `ingress.github.ignoreAuthors` (profile config only) skips listed comment authors. Details, payload examples and limitations: [`docs/MR-LINK.md`](docs/MR-LINK.md).

Do not want to configure a webhook? In the Settings tab choose **MR auto-discovery** (`mrWatch`) and let the logged-in local `gh` / `glab` / `gt` CLI read MR information and comments for worktree requirements; the corresponding CLI must be installed and logged in (`gh auth login` / `glab auth login` / `gt auth login`). It reuses the same `external.received` → MR-link flow and does not depend on a public ingress URL. `auto` picks the CLI from the workspace git remote; explicit `gh` / `glab` / `gt` uses that CLI directly. `mrWatch` can also be set in the profile or project settings (`mrWatch: auto`), but values saved through the panel win over the profile. `mrReviewer` (the review bot switch) is independent of `mrWatch`. Polling runs every 60s by default (`mrWatchIntervalMs`, profile config only, minimum 5000ms). The first successful comment read for a PR records a baseline; only comments that appear later are emitted (enabling auto-discovery on an accepted requirement does not replay old comments or wake it). Details: [`docs/MR-LINK.md`](docs/MR-LINK.md) §13.

## Per-requirement worktree (optional)

Off by default; with it off nothing changes and git is never called. Set `worktreeMode` to `per-issue` for a project (settings tab, or `"worktreeMode": "per-issue"` in `.baton/settings.json`) and new requirements default to a git worktree at `<workspace>/.baton/worktrees/<issueId>` on branch `baton/<issueId>`, cut from the current HEAD (or the profile's `config.worktreeBase`). The new-requirement drawer (and `baton_issue_create`'s optional `worktree` boolean) overrides that default per requirement: unticked / `false` works directly on the current branch of the workspace, ticked / `true` creates the worktree even when the project setting is off. `.baton/worktrees/` is added to the repository's `.git/info/exclude`, so `git status` stays clean and no tracked file changes. The session still opens in the workspace (so the sidebar groups it); its wake message names the worktree path and branch and tells the agent to work and commit only there, never on the main branch. Once the requirement is accepted or closed and its session retired, a clean worktree is removed with `git worktree remove` (no `--force`) and the branch is kept; a dirty one is left in place. A workspace that is not a git repository starts without a worktree; a git failure is a failed start (retried with backoff, then blocked). In the settings tab the field is a dropdown (off / per-issue) and remains the default for new requirements.

Acceptance does **not** merge automatically. For a worktree requirement the detail page has a **Code merge** area with two manual, stateful buttons, both enabled only after `accepted`: **Merge into `<target>`** merges the requirement branch into the main workspace (squash by default; merge commit when the repository disallows squash; disabled in red when conflicts, dirty main/worktree, wrong checked-out branch or missing branch say why), and **Create/ Merge PR** (or **MR** on GitLab/Gitea) pushes the branch and creates a PR/MR when none exists, or merges the open one when the platform reports it mergeable. GitHub is called **PR**, GitLab and Gitea **MR**. Conflicting/blocked PRs stay disabled with the platform reason and a View link. Merges keep the `baton/<issueId>` branch, update the existing PR link without waking a session, and never change the requirement state. Details: [`docs/WORKTREE.md`](docs/WORKTREE.md).

## Bots

A bot's **prompt** is an agent-scoped system prompt section (`workbench:bot-role`) on hosts that expose that service: it is re-applied with the tool policy on bind, save and unbind, so editing a prompt reaches bound sessions on their next turn. On older hosts without that service it falls back to a one-time user-message prefix on the first wake after binding.

A bot is a named definition, not a DSH session: it has a prompt, concurrency capacity, optional model, a tool policy, and whitelists for **MCP servers** and **skills**. There is no separate capability-description field: the **first line of the prompt** is the one-line summary other bots see in their roster — write what it is good at there, then the instructions on the following lines. The panel's **Bots** tab edits these properties; the **New bot** button sits under the bot list, a bot's **id** is generated (`bot-` plus 8 random base36 characters) and shown as a compact read-only line (requirements and dispatch refer to the bot by this id), and the list badges every bot as **Global** or **Project · <project>**. A new bot is either **global** (stored in the local `baton` storage domain, available everywhere) or **project-level** (stored in `<project>/.baton/bots.json` and travelling with the project); its scope is chosen when it is created and cannot be edited afterwards. Every bot also has a **Disable this bot** switch: disabled bots leave rosters and `baton_bot_list`, cannot be assigned new work and start no new sessions, while sessions already running continue; untick it to bring the bot back. A fresh install seeds a six-bot development squad as global bots — 大总管 `steward`, 产品经理 `pm`, 架构师 `architect`, 开发工程师 `developer`, 测试工程师 `tester`, 审查员 `verifier`. Seed ids avoid common host preset names (`dev`, `reviewer`, …) because a bot wins a name collision with a preset. Historical internal fields and storage keys may still say `role`; they are not a separate bot namespace.

A bot's optional **model** applies to every session opened for that bot — requirement worker sessions, fresh task dispatches and automatic-review sessions. The host model catalog resolves a bare model id or `provider/model`; a configured model that the catalog does not offer makes the session start fail instead of silently using the harness default (the auto-review path records a skip). A blank model follows the harness default or `agentDefaults`.

Every bot's agent-scoped prompt section also carries a compact **roster** of the other bots: `id（name）：summary`, where the summary is the first line of that bot's prompt (clipped to 80 characters). It lists who exists, what each is good at, and points to `baton_bot_list` for the full profile and to `baton_issue_assign` / `baton_task_dispatch` for handing work over. `baton_bot_list` returns each bot's derived `summary`, `prompt`, tool policy, `mcp`/`skills` whitelists, concurrency limit `load`, and the live in-progress count `running`, so a dispatcher can pick by capability and spare capacity. Another bot's edit refreshes your roster on the next wake (the policy apply); a bot never lists itself and disabled bots are left out of the roster and `baton_bot_list`. On hosts without agent-scoped system prompts the first-wake fallback still carries only the bot's own prompt — the roster is reachable there only through `baton_bot_list`.

A bot can have an avatar (one emoji or character); otherwise its name's first character is used. The editor offers a palette, and the avatar's hover/focus card shows the bot's details. Tools, MCP servers and Skills are tick grids in the editor, all ticked by default: untick an item to remove it from that bot's sessions. On DSH 0.3 a preset mounts its own local tools and skill providers in the preset scope, so the catalog reads the merged **global + wake preset** view (the tool grid is no longer blank). The tool policy card has a search box to filter tools by name; a failed restriction means Baton does not wake the session, but a failed host creation hook cannot prove independent external calls to that session are blocked.

- **Tool policy**: covers **non-MCP tools only** and narrows existing tools (`allow` / `deny`); adding tools needs a preset. The cards run MCP servers → Skills → Tool policy, and the save/delete bar stays pinned to the bottom of the editor while you scroll. The bot editor is a section-card settings surface: a profile hero with the avatar and name field (the generated id is a compact read-only line beneath it), a scope picker on a new bot and a **Disable this bot** checkbox, each field's caption directly under its control, and a count badge plus bulk actions in the title row of the MCP servers / Skills / Tool policy cards. The grid groups the tools (Workbench / Files & shell / Agents & messages / Goals & schedules / Background jobs / MCP resources / Skills & plugins / Other), and each group header has its own tick-all / untick-all button. Built-in tools are mapped to fixed categories; tools you added yourself are auto-grouped by name prefix (the same token before the first `_` in at least two names, e.g. `jira_create` + `jira_search` → a `jira` group), and lone unknown tools stay selectable under Other.
- **MCP servers**: tools provided by MCP servers (names starting with `mcp__`) are **not listed in the tool grid**; they are controlled solely by the server ticks here — one switch, no conflict with the tool policy: tools of a ticked server stay available, tools of an unticked server are blocked. Project-level auto-mounted MCP servers (such as `dsh-mcp-autoload`) live in their own session scope and are not controlled here.
- **Skills**: an unticked skill is shadowed in that bot's session scope by a same-name non-invocable entry, so it is absent from the skill catalog and refused by the `skill` tool and `/skill`. Other bots' sessions are unaffected. Binding, editing the bot, and every wake re-apply the selection; a newly discovered skill is hidden on the next wake.
- **Older bots**: a bot without these fields stays unrestricted (everything available). `mcp` / `skills` are whitelist arrays: `null`/absent means all, an empty array allows none. A legacy `allow` / `deny` list may still name MCP tools: those names are ignored now (the MCP server selection wins) and are dropped the next time the tool ticks are edited. `baton_bot_save` and the `botSave`/`roleSave` RPCs accept the same selection (the RPC takes JSON array strings; an empty string means all).
- If applying the tool, MCP or skills policy fails, Baton does not wake the session. A failed host creation hook does not prove that independent external calls to that session are blocked. When an older host does not know the new MCP/skills arguments, the panel refuses to silently drop a changed selection and asks you to restart DSH before saving.
The bot tools are `baton_bot_list`, `baton_bot_save`, and `baton_bot_bind`; binding takes `sessionId` and optional `botId`. `baton_bot_list` returns the enabled bots with a derived `summary` (the prompt's first line), `scope`/`workspaceTitle`, capabilities and current load — it is the place to check capabilities before assigning work. `baton_bot_save` accepts an optional `disabled` flag; the `botSave`/`roleSave` RPCs also carry `disabled`, `scope` and `workspace` (old hosts that reject the new arguments keep working through a fallback unless the user actually chose a project scope or disabled state, which then asks for a DSH restart).

A delivered decision reads `#seq event type · level → target`: the level is a phrase ("producer named the session", "task completion", "requirement session", "rule", "unrouted"), the event type says which step it was (requirement created, assigned, started, submitted…), and the target is the session title — or "unknown session" when the decision carries no session id, never an empty shell. A suppressed one shows `#seq event type` and a "blocked: gate" pill naming the gate that stopped it (cascade depth, quiet hours, budget, concurrent wakes, the session waking itself, or nothing matched), plus a plain-words outcome where one exists, e.g. "→ nothing could be woken: no follower session or matching rule yet". These sequence numbers are local; wake counts and their display need verification after the storage integration.

## Settings

The panel's **Settings** tab edits the same knobs the profile config exposes, in two layers. The layer picker is a flat row of tabs: **Global** first, then one tab per workspace, so switching projects takes one click instead of opening a dropdown.

- **Global** — applies to every requirement and lives in this instance's storage, so it survives restarts without editing a profile.
- **Project** — applies only to requirements of one workspace and is stored in `<workspace>/.baton/settings.json`. Only overrides are stored; the remaining fields inherit the global layer. Overridden fields have a reset control, and clearing all overrides restores inheritance. The project file can be shared with the repository.

Every field carries a one-line explanation under its input, because a bare label does not tell you what the knob does. The fields are the auto-assignment target (first available bot, off, or a named bot), the default concurrency for new bots (a bot's own capacity wins), the session preset for wake sessions (a single-choice dropdown built from the host's preset roster), the revival limit and cooldown, the automatic wake budget per requirement (local human comments, verdicts and assignments neither spend it nor are blocked by it; reassigning or unblocking resets it), the per-requirement worktree (off / per-issue dropdown), the automatic reviewer (a bot dropdown with *Off*), MR auto review (a bot dropdown with *Off*), MR auto-discovery (off / auto / gh / glab / gt dropdown), human final acceptance, a reviewer on a different model and the CI gate (three checkboxes), the maximum cascade depth, the concurrent-wake cap (how many wake settle phases may run in parallel; wake starts and followups stay in event order), and the liveness heartbeat interval (0 turns it off). Depth, the concurrent-wake cap, and the heartbeat are global-only: they describe the instance rather than one project.

The global layer is local to the instance. Project settings are shared files; a revision detects stale project-setting forms, which must be reloaded after a conflict. Inspect errors and resolve conflicts before continuing. Concurrent external or multi-client edits are not a distributed transaction.

## Install

```sh
dsh plugin --profile <profile> add /absolute/path/to/dsh-baton-loop
```

Restart the instance for the host half to load. The client half hot-reloads on later edits.

To try it without touching a real profile:

```sh
dsh plugin --profile scratch add /absolute/path/to/dsh-baton-loop
dsh --profile scratch --dump-config | grep workbench
```

## Use

Agents use the tools; humans use the panel (or the tools, in a headless profile).

1. An agent opens an issue: `baton_issue_create` with a title and body.
2. A human comments in the panel. The comment is an `issue.commented` event. The consumer decides: an issue with a primary session wakes that session; an issue without one records an unrouted decision and wakes nobody.
3. The woken agent reads the comment (`baton_issue_get`), dispatches work (`baton_task_dispatch`), and reports back (`baton_task_complete`).
4. Every wake and every suppression stays visible in the decision log. A dead letter is listed in the **Events** tab with its event type, sequence, subscription, attempt count and last error; **Retry from this event** requeues that subscription from the event (later events may also be replayed; wake intents keep delivered wakes idempotent).

### Waking on a timer

The bus has no scheduler of its own on purpose: DSH already schedules, and a second
timer would only race it. Two recipes cover both kinds of timed wake.

1. **Inside DSH** — a schedule task delivers its prompt to a session; that turn calls
   `baton_bus_emit` with an `external.received` or custom event type and the event
   enters the bus like any other. A matching rule decides whether and where it wakes;
   the task's own session can also be the judge.
2. **Outside DSH** — `launchd`/`cron` posts to `POST /workbench/ingress/generic`.
   The route only normalizes and appends; the decision still happens in the bus.

### MCP (Claude Code and other clients)

A profile with a web server can expose a stateless **streamable HTTP MCP** endpoint at `POST /mcp`:

```yaml
workbench:
  mcp:
    token: 'env:BATON_MCP_TOKEN'   # omitted or unresolved = disabled
    cwd: /abs/path/to/project      # optional default project directory for requests without ?cwd=
```

In Claude Code:

```sh
claude mcp add --transport http baton 'http://127.0.0.1:<port>/mcp?cwd=%2Fabs%2Fpath' \
  --header "Authorization: Bearer $BATON_MCP_TOKEN"
```

MCP tool names are unprefixed (`issue_create`, `issue_comment`, …) and come from the same definitions as the DSH `baton_*` tools. The caller is the external actor `mcp`: not human, not a DSH session, and never the default `mainSessionId`. To hand work to a DSH agent, use `assignee` or an explicit `mainSessionId`. See [`docs/MCP.md`](docs/MCP.md) for the protocol surface, auth and limits.

### Configuration

Machine-local state (bus log, cursors, bots, global settings) lives in the host's `baton` storage domain; project business data lives in `<project>/.baton/`. The default backend takes a cross-process owner lock at `$DSH_HOME/storages/baton.lock` (or `config.domainLockPath`) before opening; a second live instance against the same domain fails its boot with `domain already owned`. `config.strictStoragePath` is an optional experimental backend with its own initialized directory and `owner.lock`; it is not needed for normal use.

```yaml
workbench:
  maxDepth: 3              # wake cascades deeper than this are suppressed
  maxConcurrentWakes: 3    # max wake settle phases settling in parallel; starts stay in event order
  workspaceSyncMs: 60000   # sweep that attaches straggler sessions to their workspace; 0 = off
  workspaceSyncBatch: 40   # attachments per sweep
  perIssueWakeBudget: 20   # automatic wakes per issue before the gate closes; local human wakes bypass it and do not spend it; reassigning/unblocking resets it
  startRetryLimit: 3       # failed session starts before the requirement is blocked
  maxTaskAttempts: 3       # automatic task recoveries before the task fails and its issue is blocked
  startCooldownMs: 30000   # wait after the first failed start; doubles per attempt
  startCooldownMaxMs: 300000 # ceiling for that backoff
  quietHours: '23:00-08:00'
  mcp:
    token: 'env:BATON_MCP_TOKEN'   # enables POST /mcp; omitted = off
    cwd: ''                        # optional default project directory
  ingress:
    generic: { secret: 'env:WB_INGRESS_SECRET' }   # body cap is a fixed 256 KiB; larger gets 413
    github:
      secret: 'env:WB_GITHUB_SECRET'
      ignoreAuthors: []    # MR comment authors to skip (case-insensitive); profile config only
  notify:
    outbound:              # each { url, secret?, events?, format? }; no events = task.completed only
      - url: https://oapi.dingtalk.com/robot/send?access_token=…
        secret: env:WB_DINGTALK_SECRET
        format: dingtalk   # generic (default) | dingtalk
        events: [issue.blocked, issue.submitted, issue.machine_reviewed, issue.review_skipped, task.failed]
  autoReviewer: ''         # bot id = review every submission in a fresh session; '' / none = off
  mrReviewer: ''           # bot id = read-only review of new commits on a linked MR; '' / none = off
  mrWatch: auto            # off / auto / gh / glab / gt; panel, project or profile (saved panel values win)
  mrWatchIntervalMs: 60000 # MR auto-discovery poll interval; profile config only, minimum 5000
  humanFinalAcceptance: true   # a reviewer accept is a machine pre-review; a human decides
  reviewerDifferentModel: false # skip the review when reviewer and follower share a model
  agentDefaults: {}        # { provider, model, reasoningEffort } for fresh-session dispatch;
                           # defaults to the harness model selection when omitted
  rules: []                # seeded subscriptions, see below
```

Everything except `quietHours`, `ingress`, `notify`, `rules`, the model defaults, the three `startRetry*` knobs, `maxTaskAttempts`, `mrWatchIntervalMs` and the three auto-review switches and `requireCiPass` (which a project's `.baton/settings.json` can set) can also be edited in the panel's Settings tab; stored values win over the profile. `mrReviewer` / `mrWatch` are per-project knobs editable in the panel or profile (saved panel values win); `mrWatchIntervalMs` describes this host's polling interval, so it lives in the profile config only. The retry knobs describe how this host handles a failed start, not a per-requirement preference, so they live in the profile config only. The project layer in `<workspace>/.baton/settings.json` overrides per-project knobs for that workspace only.

A rule is data, not code:

```yaml
rules:
  - id: github-issue-assigned
    when: { source: github, type: external.received, partition: 'issue:*' }
    wake: { mode: reuse, sessionId: session-abc }
```

Both `rules` and the older `rulesSeed` are accepted (a non-empty `rulesSeed` wins). `config.rules` is read at boot only when the stored `rules` table is empty; after that, stored rules win. `when` supports `source`, `type`, `typePrefix`, `partition`, `partitionPrefix` and `label`. `partition` is an exact match unless it ends in `*`, which matches a prefix. `wake` is an alias of `then` and takes the same `{ mode, sessionId?, preset? }` action.

## Development

```sh
npm test          # node --test, no network, no install needed
npm pack --dry-run
```

Layout: `index.js` (host plugin: wiring, boot/dispose and the outward api) with its parts in `dispatch-loop.js` (bus pump and dispatch: ordered wake starts with background concurrent settles), `emit-event.js` (single event write path), `projects.js` (`.baton/` snapshots), `settings-api.js`, `roles.js`, `queue.js`, `liveness.js`, `agent-sessions.js`, `wake.js` / `wake-message.js`, `queries.js`, `commands-api.js`, `ingress-http.js`, `plugin-config.js`, `restart.js`; `workspace-sync.js` (keeps sessions grouped under the workspace that owns their cwd), `bus.js` (envelope, claim/lease, contiguous cursors, dead letters and retry), `raw-events.js` (guard against lifecycle injection through raw entry points), `policy.js` (decision chain + gates), `issue.js` (issue/task state-machine helpers), `flows.js` (state/event model definitions: states, events, triggers, consumers, designed moves), `store.js` (storage-domain tables with a synchronous shadow), `tools.js` + `tools-progress.js` + `tools-ci.js` (the nineteen tools), `ci-link.js` (CI/PR linking and the CI gate), `mr-link.js` (MR comment and new-commit review linking), `mr-watch.js` (MR auto-discovery via the local gh/glab/gt CLI), `progress.js` (issue progress records), `commands.js` (payload builders shared by tools and panel), `service.js` + `wire.js` + `typert.js` (the Remote surface), `client.js` (browser bundle) with pure-data chunks `client.spec.js`, `client.dicts.js` and `client.styles.js`, and `migrate-lean.mjs` (offline legacy migration).

The architecture has three layers: **core** (`bus/policy/issue/flows/stages/progress/settings/project-files/...`; imports only `node:*` and other core modules) → **ports** ([`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) §2: agentRuntime, toolPolicy, workspaces+sessions, models, http, storage; `port-contract.test.js` pins their shared semantics) → **adapters** (`host-dsh.js` is the only DSH adapter, `index.js` is the composition root, `client*.js` is the DSH client shell). Host calls are allowed only in `arch-boundary.test.js`'s `ALLOWED` list; a core module that mentions `ctx` or a DSH service name fails the test. `ALLOWED` is a ratchet — it may only shrink. The goal is that another harness or a standalone app replaces adapters and the composition root, never the core.

`WB_DEBUG=1` writes a boot trace to `/tmp/wb-workbench-debug.log`.

The client chunks are pure data fetched with `require.async` after `client.js` loads. Because the host hashes only the main client file, editing a chunk needs a main-bundle revision bump to take effect: run `npm run watch:client` while developing, or `touch client.js` after the edit. The browser must then reload the page; a host restart is not required. `npm run watch:client` watches `client.*.js` chunks and touches `client.js` after a short debounce.

Editing the host half (`wire.js`, `index.js`) only takes effect after a restart, and a `dsh web` started from a terminal has no supervisor, so the panel can relaunch its own host: turn on **Settings → Development mode** and a **Restart DSH** button appears next to Refresh — no file edit, no restart of the running host (the switch is a global setting). The same key can be set as `devMode: true` in the workbench entry's config; prefer the Settings page to avoid editing the profile by hand. On unload, the plugin waits for in-flight operations and closes its storage domain so its name can be reused on reload. This does not guarantee that other plugins or host configuration reloads succeed. It spawns a detached shim that waits for the old process to release the port, relaunches the same command line, and the page reloads onto the new process. Off by default — the button is a development switch, not a property of a local install (linked installs are the normal case). Two boundaries: the new process stops writing to the old terminal, and a failed relaunch does not roll back — restart by hand.

## Status

The default project-storage path, recovery, concurrent-edit guards, migration script and RPC contracts have automated coverage (`npm test` includes the full suite, including architecture and port-contract tests). Real-host smoke runs are environment-dependent: on the previously tested DSH 0.3.0-rc.4 install the smoke stopped at the host-side client-module 404, and real LLM/webhook sessions, Windows strict storage and the older draft migrations were not re-verified in this round. See `AGENTS.md` and `docs/VALIDATION.md` for the evidence trail and remaining gaps.

## Uninstall

```sh
dsh plugin --profile <profile> remove dsh-baton-loop
```

Uninstalling the plugin does not mean project files or local data have been removed. Project data lives under each workspace's `.baton/`; global bot definitions, settings and local runtime state use the local `baton` storage domain. Review and back up data before any manual removal.

## License

MIT
