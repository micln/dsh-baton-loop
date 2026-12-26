# Baton configuration

English | [中文](CONFIGURATION.zh.md)

Profile-level configuration and seeded rules. Knobs editable from the panel and their global/project layers are described in [SETTINGS.md](SETTINGS.md); for the MCP endpoint’s setup, protocol and tool list see [MCP.md](MCP.md).

## MCP endpoint

A web-enabled profile can expose a stateless Streamable HTTP MCP endpoint at `POST /mcp`. Configure `workbench.mcp.token` (for example `env:BATON_MCP_TOKEN`; omitted or unresolved means disabled) and the optional `workbench.mcp.cwd` in the profile YAML below, then connect an MCP client with Bearer authentication. The Claude Code command, protocol scope, tool names and caller identity are in [MCP.md](MCP.md).

## Profile configuration

Machine-local state (bus log, cursors, bots, global settings) lives in the host's `baton` storage domain; project business data lives in `<project>/.baton/`. The default backend takes a cross-process owner lock at `$DSH_HOME/storages/baton.lock` (or `config.domainLockPath`) before opening; a second live instance against the same domain fails its boot with `domain already owned`. The lock records the pid and hostname; when a local owner process has exited, the next start reclaims its lock (including Windows 0.1.0 leftovers without a hostname), while live, foreign-host, or corrupt locks still fail closed. Windows does not support directory fsync, so the directory-entry durability barrier runs only on POSIX; file contents are still fsynced. `config.strictStoragePath` is an optional experimental backend with its own initialized directory and `owner.lock`; it is POSIX-only and not needed for normal use.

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
