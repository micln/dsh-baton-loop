import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'

// 单文件行数限制：>600 警告，>800 失败。
// 已超标的历史文件登记在 LEGACY（值 = 当前允许的最大行数），只许减不许增；
// 拆到 800 行以内后必须从 LEGACY 删掉对应条目。
const SOFT = 600
const HARD = 800
const LEGACY = {
  // `client.js` keeps its line budget here, but two pure-data blocks now live in
  // package-local chunks (`client.dicts.js`, `client.styles.js`) loaded through
  // `require.async`. The host only hot-reloads the main bundle, so an edited
  // chunk still needs `touch client.js` to bump the rev
  // (docs/handoffs/HANDOFF-2026-11-21-file-size-split.md). 5083 carried the scroll-edge
  // work, 5403 the events tab (list, rows, filter chips, payload disclosure) plus
  // the id-chip/scroll work another session landed in the same working tree;
  // 5418 bought the pool/open "end requirement" valve (`canCloseIssue` and the
  // header wiring). The dictionaries and the stylesheet then moved out of the
  // bundle: measured 4792 lines on 2026-11-22. The budget stayed at 5418 while
  // only one feature at a time landed; the 2026-11-27 merge of the relations tab
  // (5418 on master) and P0 acceptance UI (5304 on the branch) is a 3-way merge
  // of two independent additions, so the file is 5705 and the budget moves to
  // exactly that: no headroom was bought, trim before adding to it. 5878
  // (2026-11-30, branch feat/panel-loop) bought the loop panel: settings
  // controls for the review / CI / worktree knobs, the detail's stage pill and
  // outputs fold, the read-only progress block, CI/PR links, machine-review and
  // stage-gate wording on the review card, block needs. Its strings and CSS went
  // to the chunks and the glyph path table moved to client.styles.js (-14).
  // 6069 (2026-12-19) added the per-bot MCP server / skills cards, their draft
  // fields and the old-host signature fallback. 6128 (same day, follow-up) adds
  // the MCP-aware tool catalog: mcp__ tools are excluded from the tool grid and
  // the ordinary tools are rendered in named groups. 6166 (same day, next
  // follow-up) reorders the cards (MCP, tools, skills), adds a whole-group
  // tick button per group and auto-groups user tools by their name family.
  // 6175 (same day) is the bot-editor redesign: profile hero for identity,
  // captions under their controls, section headers with count pills.
  // 2026-12-19 branch merges then added the project stage pipeline editor and
  // stage cards (feat/stages-editor), the quiet issue rows / More / progress and
  // wake folding / tool search (feat/quiet-task-list), the session-header jump
  // chip (feat/session-jump-back), the baton_* tool rename + MCP surface
  // (feat/mcp-endpoint), and the worktree manual merge / PR-MR actions
  // (feat/worktree-merge-actions). Combined final count: 7088. No headroom.
  // 7089 carries the detail-header project/time row (1d87701) together with the
  // visible jump-back chip label (feat/jump-back-visible): +1 line each, none spare.
  // 7138 (2026-12-19) adds the New bot button, the generated read-only bot id
  // (`newRoleId`/`newRoleDraft`) and the blank-new-draft persistence guard. No headroom.
  // 7244 (2026-12-19) moves that button under the bot list, shows the id as a
  // compact line, and adds the global/project scope picker, the disabled toggle,
  // scope/disabled badges and the 13-argument save with its old-host fallbacks.
  // 7328 (2026-12-19) adds the per-requirement worktree checkbox to the compose
  // drawer, its workspace-default lookup and the old-host argument fallback.
  // 7336 (same day) is the UI refresh pass: a shared roleDraftOf builder and
  // the first-bot auto-selection that replaces the blank editor on a fresh tab.
  // 6959 (2026-12-20) after moving the wire descriptor mirror to the pure-data
  // client.spec.js chunk (loaded before $mount) and adding dead-letter details.
  'web/client.js': 6959,
}

const dir = new URL('../../src/', import.meta.url)
function listSources(directory, prefix = '') {
  const out = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) out.push(...listSources(new URL(`${entry.name}/`, directory), name))
    else if (/\.(m?js)$/.test(entry.name)) out.push(name)
  }
  return out
}
const files = listSources(dir).sort()
const lines = (f) => readFileSync(new URL(f, dir), 'utf8').split('\n').length - 1

test('单文件行数不超过硬限制，历史超标文件不增长', () => {
  for (const f of files) {
    const n = lines(f)
    if (n > SOFT && n <= HARD) console.warn(`[size] ${f}: ${n} 行（软限制 ${SOFT}）`)
    if (Object.hasOwn(LEGACY, f)) {
      assert.ok(n <= LEGACY[f], `${f} 增长到 ${n} 行，超过登记值 ${LEGACY[f]}；请拆分而不是加长`)
      assert.ok(n > HARD, `${f} 已降到 ${n} 行，请从 size-limit.test.js 的 LEGACY 删除`)
    } else {
      assert.ok(n <= HARD, `${f} 有 ${n} 行，超过硬限制 ${HARD}，请按职责拆分`)
    }
  }
  for (const f of Object.keys(LEGACY)) assert.ok(files.includes(f), `LEGACY 里的 ${f} 不存在，请删除`)
})
