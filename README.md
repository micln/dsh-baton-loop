# dsh-baton-loop (Baton)

**Hand a requirement to a DeepSeek Harness agent, then take it back for acceptance.** Baton is a durable event bus, an issue workflow, and a wake-decision layer for DSH agents.

English | [中文](README.zh.md)

![Baton panel](docs/screenshots/panel-needs-me.png)

DSH already runs agents in sessions. Baton adds the middle layer: what should wake an agent, who decides, and who is waiting for the result.

- **Ingress never wakes anything.** Webhooks, scripts, and comments become bus events and stop there.
- **A consumer decides.** An issue's bound session, a rule, or a bot picks the target; every wake and suppression is logged.
- **Issues outlive sessions.** Comments, evidence, and decisions stay on the issue.

> **Status: 0.1.0, not yet published on npm; project-storage and migration integration are still under review.** Automated tests cover the current checkout; real-host and real-LLM boundaries are listed in [VALIDATION.md](docs/contributing/VALIDATION.md). Requires DSH `>=0.2 <0.4`; the panel, HTTP ingress, and MCP need a web or desktop profile, while tools and storage also work headless.

## Quickstart

Requires Node `^22.19.0 || >=24.0.0` and a DSH profile.

1. Add this plugin to a profile and restart that DSH instance:

   ```sh
   dsh plugin --profile <profile> add /absolute/path/to/dsh-baton-loop
   dsh --profile <profile> --dump-config | grep workbench
   ```

   The host half loads on restart; the client half hot-reloads on later edits.

2. Open **Baton** in the DSH sidebar and choose **＋ New requirement** (title, body, workspace). Pick a bot to follow up, or leave the requirement in the pool.
3. The bot works in its session and submits for acceptance with evidence (`baton_issue_submit`); accept or reject in the panel. Acceptance wakes nobody; a rejection wakes the follower.

Try it in a scratch profile without touching a real one:

```sh
dsh plugin --profile scratch add /absolute/path/to/dsh-baton-loop
dsh --profile scratch --dump-config | grep workbench
```

## What you get

| Surface | What it does |
|---|---|
| Issues and acceptance | Project-scoped requirements with a comment stream, labels, acceptance criteria and evidence, independent review, and a durable wake-decision log. |
| Bots and dispatch | Named agent profiles with prompt, model, concurrency, and tool/MCP/skill policy; queueing, session reuse, recovery, and wake budgets. |
| Panel | Full-page Baton board with Requirements, Events (including dead letters and retry), Relations, Bots, and Settings; search, keyboard shortcuts, and drafts. |
| Automation | Optional multi-stage flows, automatic reviewer, outbound notifications (generic or DingTalk), CI/PR linking, MR review, and per-requirement git worktrees with manual merge/PR. |
| Entry points | 19 `baton_*` agent tools, HTTP ingress (`/workbench/ingress/generic`, `/github`), and a stateless Streamable HTTP MCP endpoint (`/mcp`). |
| Storage | Machine-local runtime in the host `baton` storage domain; shareable project state under `<workspace>/.baton/`. |

## Documentation

The full index is [docs/README.md](docs/README.md).

- **Understand how to use it:** [User guide](docs/guides/USER-GUIDE.md) ([中文](docs/guides/USER-GUIDE.zh.md)) covers the panel, requirement journey, acceptance, bots, stages, CI/MR links, worktrees, and settings.
- **Configure it:** [Configuration](docs/guides/CONFIGURATION.md) ([中文](docs/guides/CONFIGURATION.zh.md)) for profile YAML, MCP, ingress, notifications, and rules.
- **Look up behavior:** [LIFECYCLE](docs/guides/LIFECYCLE.md), [BOTS](docs/guides/BOTS.md), [SETTINGS](docs/guides/SETTINGS.md), [STAGES](docs/guides/STAGES.md), [WORKTREE](docs/guides/WORKTREE.md), [CI-LINK](docs/guides/CI-LINK.md), [MR-LINK](docs/guides/MR-LINK.md), [REVIEW-NOTIFY](docs/guides/REVIEW-NOTIFY.md), [PROGRESS](docs/guides/PROGRESS.md), [FLOWS](docs/guides/FLOWS.md), [MCP](docs/guides/MCP.md), [DATA-MODEL](docs/guides/DATA-MODEL.md), [PANEL-CLIENT](docs/guides/PANEL-CLIENT.md) (development-oriented).
- **Contribute:** [AGENTS.md](AGENTS.md) for commands and non-obvious rules; [architecture](docs/contributing/ARCHITECTURE.md), [hard constraints](docs/contributing/HARD-CONSTRAINTS.md), [validation](docs/contributing/VALIDATION.md), and [release notes](docs/contributing/RELEASE.md) for maintainers.

## Development

```sh
npm test                     # node --test "test/**/*.test.js", offline
npm run watch:client         # touch src/web/client.js when a pure-data chunk changes
npm pack --dry-run           # check the published file list
node scripts/host-smoke.mjs  # real-host smoke test in an isolated DSH_HOME
```

Source is grouped by role under `src/`: `host/` (DSH adapter, Remote surface, config), `domain/` (event, issue, policy, and stage model), `storage/` (persistence, settings, migration), `runtime/` (dispatch, wake, bots, queue, recovery), `integrations/` (HTTP/MCP ingress, CI/MR, worktrees, notifications), `tools/`, `api/` (panel queries and commands), and `web/` (browser bundle plus its sibling `client.*.js` chunks). Tests mirror these groups under `test/`; `test/meta/` holds architecture and size ratchets.

## Uninstall

```sh
dsh plugin --profile <profile> remove dsh-baton-loop
```

Removing the plugin does not delete project data under `<workspace>/.baton/` or the local `baton` storage domain; review and back up data before removing it manually.

## License

MIT
