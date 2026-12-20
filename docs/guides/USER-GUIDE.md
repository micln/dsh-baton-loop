# Baton user guide

English | [中文](USER-GUIDE.zh.md)

How Baton behaves once installed: projects, the panel, the requirement journey, acceptance, optional workflow features and bots. For installation see the [README](../../README.md); for every profile knob see [CONFIGURATION.md](CONFIGURATION.md).

## Projects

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

## Project data and sharing

The integration stores versioned JSON records under each project: `.baton/issues/<id>.json` and `.baton/tasks/<id>.json` hold current business state; `.baton/events/<id>.json` holds event history; `.baton/settings.json` holds project overrides. The state files, not event history, are authoritative. Shared events are not replayed to reconstruct state or wake agents, and external edits do not invent events. Event identities are distinct from machine-local bus sequence numbers.

Project data can be exchanged through Git, but Git is not a coordination service. Partial synchronization of related state and event files is unsafe; review and synchronize project data together. The intended runtime rereads external additions and changes and applies state rules; deletion stops tracking and scheduling new work, without terminating existing sessions. Invalid JSON or conflict markers must be reported without overwriting the last valid snapshot; execution must stop where valid state cannot be established. Resolve Git conflicts manually. Locking, backups, atomic replacement and verification apply to individual files, not a transaction across files. Locks only coordinate cooperating writers: an editor or Git can race between a check and replacement. Pause project writers during manual edits and Git operations; a failed operation can leave partial changes requiring inspection and recovery.

Project-file updates can leave backups inside `.baton/`, including previous sensitive content; lock and temporary files can also appear there. Migrated historical events may retain paths from the old machine in their payload or subject. Review project files for privacy before sharing them through Git, and, as appropriate, ignore backups, locks and temporary files without deleting data needed for recovery.

Complete host sessions, local cursors, leases, deduplication and other runtime state stay on the machine; sharing project files does not transfer a session or coordinate multiple machines. Session-origin labels may include `user@hostname#agentName`, can be exposed by Git, and are not security identities. If a referenced session is unavailable, inspect its origin and follow the existing recovery policy; do not assume a replacement session is created.

## Migration

Migration from the old local store and `.agents/baton-loop.json` is intended as a one-time offline operation, not automatic startup conversion or long-term dual-format support. **Integration and migration remain under review; do not treat these steps as a verified production migration.** Stop all old and new writers and Git synchronization before planning or applying. Old versions do not honor the locks or cutover marker; do not restart them after cutover. Preserve the old data, establish ownership, and check counts, content and associations. Global bots, global settings and machine-local runtime state stay in the original domain.

Legacy domains (`baton`, `workbench`) are imported once, offline, by the lean script `scripts/migrate-lean.mjs` (stop every DSH instance that loads the plugin first). Records that cannot be attributed to the chosen project (other projects, tasks without an issue, unattributable events) are skipped and counted, not forced through; on conflicting issue ids the newer `updatedAt` wins. Sources are copied to `<source>.pre-project-<timestamp>` before writing; existing project files are never overwritten.

```sh
node scripts/migrate-lean.mjs --project <abs-project> --source <abs-domain-dir> [--source <abs-domain-dir> ...] --domain <abs-host-baton-domain-dir>   # dry-run
# repeat with --apply to write .baton/{issues,tasks,events} and the cutover marker (meta/projectStorageV1) in --domain
```

The older strict `migration.js` / `strict-import.js` are unfinished drafts: they are not used and are not included in the npm package. `scripts/migrate-lean.mjs` is included.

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

**Progress records.** Every issue has one progress record (what was tried, what blocks it, what comes next, plus optional notes), stored in the issue's state file. Agents write it with `baton_progress_update` at key points and read it with `baton_issue_get`; writing progress wakes no session and never changes the issue's state. Recovery, rejection, unblock and task-recovery wakes include a "last progress" section when a record exists; a rejection's review note is kept separately as the latest rejection note (only the newest is kept). Each field has a length limit and is truncated beyond it. Details: [docs/guides/PROGRESS.md](PROGRESS.md).

See [`LIFECYCLE.md`](LIFECYCLE.md) for the full journey and [`MCP.md`](MCP.md) for the tool list.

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

`baton_issue_block` takes `needs: 'agent'` for a block the agent resolves itself (waiting for a subtask) — no notification; the default `human` notifies. Automatic stops (relive or wake budget spent, failed starts, failed subtasks) count as `human`. Details: [docs/guides/REVIEW-NOTIFY.md](REVIEW-NOTIFY.md).

## Multi-stage requirements (optional, per project)

Without `.baton/stages.json` nothing changes. With it, each requirement runs through project-defined stages (for example review → design → dev → QA); each stage can name its bot, gate (`none` / `reviewer` / `human`), reviewer, round limit, timeout and optional acceptance criteria. A missing first-stage bot, or an exhausted round limit or timeout, blocks the requirement for a human; an invalid file leaves that project running without stages.

The panel edits the same file under **Settings → project layer → Stage pipeline** with structured cards (falling back to raw text while the file is invalid); the requirement detail shows the current stage and the Relations tab draws the pipeline. How stages advance, what each gate means, the full JSON shape and escalation rules: [STAGES.md](STAGES.md) (Chinese).

## CI / PR linking and the CI gate (optional gate)

GitHub CI/PR events and generic `ci` / `pr` payloads arriving at the HTTP ingress are matched to a requirement by explicit issue id, by a `baton/<issueId>` branch, through an already linked branch/commit/PR, or by the issue id in the PR title, body or branch. They update the requirement's linked PRs and its CI roll-up without changing its state; the first failure of a commit wakes the follower once, while success never wakes. `baton_issue_link` registers a PR manually; `requireCiPass` (off by default) makes green CI a condition for submitting and accepting. Matching order, payload shapes and gate behavior: [CI-LINK.md](CI-LINK.md) (Chinese).

## MR linking (comments and new-commit review)

GitHub comment/review webhooks and generic `mr_comment` / `pr` payloads can append MR comments to a requirement (reopening it if accepted) and wake the follower. New commits open a fresh, read-only review session for the optional `mrReviewer` bot. Without a webhook, `mrWatch` (Settings → MR auto-discovery) can poll for worktree requirements through the locally installed and logged-in `gh`, `glab` or `gt` CLI. Author filtering, payload examples, dedupe and polling limits: [MR-LINK.md](MR-LINK.md) (Chinese).

## Per-requirement worktree (optional)

Worktree mode is off by default. Set `worktreeMode` to `per-issue` (Settings, or `.baton/settings.json`) and each new requirement gets a git worktree at `<workspace>/.baton/worktrees/<issueId>` on branch `baton/<issueId>`; the new-requirement checkbox overrides that default per requirement. A clean worktree is removed when the requirement is accepted or closed and its session retired; the branch is kept. Acceptance never merges automatically: after acceptance the detail page offers a manual local merge and PR/MR creation or merge. Setup, failure semantics and merge preconditions: [WORKTREE.md](WORKTREE.md) (Chinese).

## Bots

A bot is a named definition — a prompt, concurrency limit, optional model, non-MCP tool policy, and MCP-server/skill allowlists — not a DSH session. A fresh install seeds six global bots: `steward` (大总管), `pm`, `architect`, `developer`, `tester` and `verifier`. Create or edit bots in the **Bots** tab; a bot can be global or project-level, can be disabled, and its generated id is how requirements refer to it. The **first line of its prompt** is the one-line ability summary shown to other bots in their roster.

Assign a requirement to a bot to queue it, or let auto-assignment choose one. A bot's optional model applies to every session opened for it; editing its prompt reaches bound sessions on their next turn (older hosts without agent-scoped system prompts fall back to a first-wake prefix). The Bots tab ticks which MCP servers, skills and non-MCP tools a bot may use; an unticked item is hidden or removed for that bot's sessions. `baton_bot_list` returns each enabled bot's derived summary, permissions and current load, while `baton_bot_save` and `baton_bot_bind` edit and bind bots from an agent. Seeding, scope and binding rules, policy fallback and older-host behavior: [BOTS.md](BOTS.md) (Chinese).

## Settings

The **Settings** tab edits settings in two layers, one tab each: **Global** (first; applies to every requirement in this instance and survives restarts) and one tab per workspace, stored in `<workspace>/.baton/settings.json` as overrides of the global layer. Overridden fields show a reset control; clearing all overrides restores inheritance. The global layer is local to this instance; the project file can be shared, so a stale form is rejected by revision and must be reloaded before retrying.

Settings include the auto-assignment target, default concurrency for new bots, the session preset for wake sessions, revival limits, the automatic wake budget, worktree mode, the auto-reviewer and MR-reviewer bots, MR auto-discovery, human final acceptance, reviewer-different-model, the CI gate, and the instance-wide cascade depth, concurrent-wake cap and heartbeat interval. Profile-only knobs (retry limits, `mrWatchIntervalMs`, …) are not in the panel. Field-by-field reference and save semantics: [SETTINGS.md](SETTINGS.md) (Chinese); profile YAML is in [CONFIGURATION.md](CONFIGURATION.md).

## Waking on a timer

The bus has no scheduler of its own on purpose: DSH already schedules, and a second
timer would only race it. Two recipes cover both kinds of timed wake.

1. **Inside DSH** — a schedule task delivers its prompt to a session; that turn calls
   `baton_bus_emit` with an `external.received` or custom event type and the event
   enters the bus like any other. A matching rule decides whether and where it wakes;
   the task's own session can also be the judge.
2. **Outside DSH** — `launchd`/`cron` posts to `POST /workbench/ingress/generic`.
   The route only normalizes and appends; the decision still happens in the bus.
