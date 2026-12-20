// One-off, offline migration of legacy `baton` / `workbench` storage domains into
// one project's `.baton/`. Lean on purpose: records that cannot be migrated are
// skipped and reported, never forced through.
//
//   node migrate-lean.mjs --project /abs/project --source /abs/storages/baton [--source /abs/storages/workbench] \
//        [--domain /abs/storages/baton] [--apply]
//
// Earlier --source wins on conflicts unless the later record has a newer
// `updatedAt`. Stop every DSH instance that loads this plugin before --apply.
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { hostname, userInfo } from 'node:os'
import { join, resolve } from 'node:path'
import { validateRecord } from '../src/storage/project-files.js'

const args = process.argv.slice(2)
const opt = (name, many = false) => {
  const out = []
  for (let i = 0; i < args.length; i++) if (args[i] === name) out.push(args[++i])
  return many ? out : out[0]
}
const project = opt('--project') && realpathSync(resolve(opt('--project')))
const sources = opt('--source', true).map(path => resolve(path))
const domain = opt('--domain') && resolve(opt('--domain'))
const apply = args.includes('--apply')
if (!project || sources.length === 0) throw new Error('usage: --project <dir> --source <domain dir> [--source ...] [--domain <host baton domain dir>] [--apply]')

const origin = `${userInfo().username}@${hostname()}#DSH`
const sha = text => createHash('sha256').update(text).digest('hex')
const read = (dir, table) => {
  const folder = join(dir, table)
  if (!existsSync(folder)) return []
  return readdirSync(folder).filter(name => name.endsWith('.json')).map(name => ({ name, doc: JSON.parse(readFileSync(join(folder, name), 'utf8')) }))
}

const report = { project, skipped: [], conflicts: [], counts: {} }
const issues = new Map(), tasks = new Map(), events = new Map()
let cutoffSeq = 0

for (const source of sources) {
  const seq = read(source, 'meta').find(row => row.name === 'seq.json')?.doc.record.value
  if (Number.isSafeInteger(seq)) cutoffSeq = Math.max(cutoffSeq, seq)
  for (const { doc } of read(source, 'issues')) {
    const issue = doc.record.issue
    if (issue.workspacePath !== project) { report.skipped.push(`issue ${issue.id}: other project ${issue.workspacePath}`); continue }
    const { workspacePath, workspaceId, workspaceTitle, cwd, ...rest } = issue
    const prior = issues.get(issue.id)
    if (prior) {
      if (JSON.stringify(prior) !== JSON.stringify(rest)) report.conflicts.push(`issue ${issue.id}: ${prior.state}@${prior.updatedAt} vs ${rest.state}@${rest.updatedAt}`)
      if ((rest.updatedAt ?? 0) <= (prior.updatedAt ?? 0)) continue
    }
    issues.set(issue.id, rest)
  }
  for (const { doc } of read(source, 'tasks')) {
    const task = doc.record.task
    if (!task.issueId) { report.skipped.push(`task ${task.id}: no issue`); continue }
    const prior = tasks.get(task.id)
    if (prior && (task.updatedAt ?? 0) <= (prior.updatedAt ?? 0)) continue
    tasks.set(task.id, task)
  }
}
// Second pass: tasks need their issue; events need an issue or task in this project.
for (const [id, task] of tasks) if (!issues.has(task.issueId)) { report.skipped.push(`task ${id}: issue ${task.issueId} not migrated`); tasks.delete(id) }
for (const issue of issues.values()) issue.tasks = (issue.tasks ?? []).filter(id => tasks.get(id)?.issueId === issue.id)
for (const source of sources) {
  for (const { doc } of read(source, 'log')) {
    const event = doc.record.event
    const refs = [event.payload?.issueId, event.subject?.kind === 'issue' ? event.subject.id : undefined]
    const taskId = event.payload?.taskId ?? (event.subject?.kind === 'task' ? event.subject.id : undefined)
    if (taskId && tasks.has(taskId)) refs.push(tasks.get(taskId).issueId)
    const known = refs.filter(Boolean)
    if (known.length === 0 || !known.every(id => issues.has(id))) { report.skipped.push(`event ${event.id}: not attributable to ${project}`); continue }
    const stableId = `legacy_${sha(JSON.stringify(event))}`
    if (events.has(stableId)) continue
    events.set(stableId, { ...event, id: stableId, eventId: event.id, stableId, legacy: { scope: 'source-local', id: event.id, seq: event.seq, causationId: event.causationId ?? null, correlationId: event.correlationId ?? null, references: {} } })
  }
}

// Sessions started on this machine: mark the origin so recovery may use them.
for (const issue of issues.values()) if (issue.leadSessionId && !issue.sessionOrigin) issue.sessionOrigin = origin

const outputs = []
for (const [kind, map] of [['issues', issues], ['tasks', tasks], ['events', events]]) {
  for (const [id, record] of map) {
    try { validateRecord(kind, id, record) } catch (error) { report.skipped.push(`${kind}/${id}: ${error.message}`); continue }
    outputs.push({ kind, id, file: join(project, '.baton', kind, `${id}.json`), text: `${JSON.stringify({ version: 1, record }, null, 2)}\n` })
  }
}
report.counts = Object.fromEntries(['issues', 'tasks', 'events'].map(kind => [kind, outputs.filter(item => item.kind === kind).length]))
report.cutoffSeq = cutoffSeq

if (!apply) { console.log(JSON.stringify({ mode: 'dry-run', ...report, skipped: report.skipped.length, skippedSample: report.skipped.slice(0, 15) }, null, 2)); process.exit(0) }

const stamp = new Date().toISOString().replace(/[:.]/g, '-')
for (const source of sources) cpSync(source, `${source}.pre-project-${stamp}`, { recursive: true, errorOnExist: true })
let written = 0, kept = 0
for (const item of outputs) {
  mkdirSync(join(project, '.baton', item.kind), { recursive: true })
  if (existsSync(item.file)) { kept += 1; continue }
  const temp = `${item.file}.tmp-${process.pid}`
  writeFileSync(temp, item.text, { flag: 'wx', mode: 0o600 })
  renameSync(temp, item.file)
  written += 1
}
if (domain) {
  mkdirSync(join(domain, 'meta'), { recursive: true })
  const marker = join(domain, 'meta', 'projectStorageV1.json')
  if (!existsSync(marker)) writeFileSync(marker, `${JSON.stringify({ version: 1, record: { value: { version: 1, legacyCutover: true, cutoffSeq } } }, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
}
console.log(JSON.stringify({ mode: 'apply', ...report, skipped: report.skipped.length, written, kept, marker: Boolean(domain) }, null, 2))
