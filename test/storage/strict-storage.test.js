import nodeTest from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStrictStorageDomain } from '../../src/storage/strict-storage.js'
import { Bus } from '../../src/domain/bus.js'
import { openStore, TABLES, WORKBENCH_DOMAIN } from '../../src/storage/store.js'

// Strict storage explicitly requires POSIX directory fsync; exercise its suite
// on supported platforms instead of treating the expected Windows refusal as a failure.
const test = process.platform === 'win32'
  ? (name, fn) => nodeTest(name, { skip: 'strict storage is POSIX-only' }, fn)
  : nodeTest

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'baton-strict-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}
function ready(root) {
  writeFileSync(join(root, 'ready.json'), JSON.stringify({ version: 1, domain: 'baton', layout: 'per-record' }))
  writeFileSync(join(root, 'manifest.json'), JSON.stringify({ version: 1, domain: 'baton', tables: Object.fromEntries(Object.values(TABLES).map(name => [name, {}])) }))
}
function row(root, table, key, value) {
  const dir = join(root, table)
  mkdirSync(dir, { recursive: true })
  const bytes = Buffer.from(JSON.stringify({ version: 1, record: value }))
  writeFileSync(join(dir, `${key}.json`), bytes)
  const path = join(root, 'manifest.json'), manifest = JSON.parse(readFileSync(path, 'utf8'))
  manifest.tables[table][key] = createHash('sha256').update(bytes).digest('hex')
  writeFileSync(path, JSON.stringify(manifest))
}

test('保留每张表的宿主原值，兼容 Store 并可关闭重开', async t => {
  const root = fixture(t)
  ready(root)
  for (const table of Object.values(TABLES)) row(root, table, 'one', { value: { table, role: { allow: ['x'] }, settings: { maxDepth: 5 } } })
  const store = await openStore(createStrictStorageDomain(root))
  for (const table of Object.values(TABLES)) assert.deepEqual(store.get(table, 'one'), { value: { table, role: { allow: ['x'] }, settings: { maxDepth: 5 } } })
  await store.put('meta', 'new', { value: { autoAssignRole: 'steward' } })
  await store.del('rules', 'one')
  assert.equal(await store.flush(), true)
  await store.close()
  assert.equal(existsSync(join(root, 'owner.lock')), false)
  const reopened = await openStore(createStrictStorageDomain(root))
  assert.deepEqual(reopened.get('meta', 'new'), { value: { autoAssignRole: 'steward' } })
  assert.equal(reopened.get('rules', 'one'), undefined)
  await reopened.put('meta', 'new', { value: { autoAssignRole: 'changed' } })
  assert.equal(await reopened.flush(), true)
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'meta', 'new.json'), 'utf8')), { version: 1, record: { value: { autoAssignRole: 'changed' } } })
  await reopened.close()
})

test('真实 Bus.append 和 decision 的未定义可选字段按宿主 JSON 语义持久化并重开', async t => {
  const root = fixture(t); ready(root)
  const store = await openStore(createStrictStorageDomain(root))
  const bus = new Bus(store, { maxDepth: 8, now: () => 1234 })
  const { event, errors } = bus.append({ type: 'test.event', source: 'test', partition: 'test', payload: { keep: 1, optional: undefined, nested: { absent: undefined, yes: true } } })
  assert.deepEqual(errors, [])
  const decision = { eventId: event.id, seq: event.seq, type: event.type, level: 'L4', mode: 'none', sessionId: undefined, preset: undefined, reason: 'test', suppressed: undefined, decidedAt: 1234 }
  await store.put('decisions', 'decision', { decision })
  assert.equal(await store.flush(), true, String(store.lastWriteError))
  await store.close()
  const reopened = await openStore(createStrictStorageDomain(root))
  assert.deepEqual(reopened.get('log', event.id), { event: JSON.parse(JSON.stringify(event)) })
  assert.deepEqual(reopened.get('decisions', 'decision'), { decision: JSON.parse(JSON.stringify(decision)) })
  await reopened.close()
})

test('拒绝其他有损 JSON 值且不修改原记录', async t => {
  const root = fixture(t); ready(root); row(root, 'meta', 'one', { value: 1 })
  const domain = await createStrictStorageDomain(root).open(WORKBENCH_DOMAIN)
  const table = domain.table('meta'), path = join(root, 'meta', 'one.json'), original = readFileSync(path)
  const sparse = []; sparse.length = 1
  const extended = [1]; extended.extra = 2
  const hidden = {}; Object.defineProperty(hidden, 'secret', { value: 1 })
  const accessor = { get value() { return 1 } }
  const symbolKey = { [Symbol('x')]: 1 }
  const cycle = {}; cycle.self = cycle
  for (const value of [undefined, NaN, Infinity, -Infinity, -0, 1n, () => {}, Symbol('x'), { value: NaN }, { fn: () => {} }, { symbol: Symbol('x') }, [undefined], sparse, extended, hidden, accessor, symbolKey, cycle, new Date(), new Map(), { toJSON() { return {} } }]) {
    await assert.rejects(table.put('one', value), undefined, String(value))
    assert.deepEqual(readFileSync(path), original)
    assert.equal(existsSync(join(root, 'intent.json')), false)
  }
  await domain.close()
})

test('无标识、坏标识、坏清单都禁止打开，且不初始化', async t => {
  for (const invalid of ['missing-ready', 'bad-ready', 'bad-version', 'missing-manifest', 'bad-manifest']) {
    const root = fixture(t)
    if (invalid !== 'missing-ready') ready(root)
    if (invalid === 'bad-ready') writeFileSync(join(root, 'ready.json'), '{bad')
    if (invalid === 'bad-version') writeFileSync(join(root, 'ready.json'), JSON.stringify({ version: 2, domain: 'baton', layout: 'per-record' }))
    if (invalid === 'missing-manifest') unlinkSync(join(root, 'manifest.json'))
    if (invalid === 'bad-manifest') writeFileSync(join(root, 'manifest.json'), '{}')
    await assert.rejects(openStore(createStrictStorageDomain(root)), undefined, invalid)
    assert.equal(existsSync(join(root, 'owner.lock')), false)
  }
})

test('有有效标识时，损坏或非 v1 记录、未知路径及符号链接均禁止打开', async t => {
  for (const kind of ['json', 'version', 'envelope', 'unexpected-table', 'unknown-file', 'symlink', 'table-symlink', 'bad-key', 'nested', 'intent']) {
    const root = fixture(t); ready(root); row(root, 'meta', 'good', { value: 5 })
    const dir = join(root, 'meta'), path = join(dir, 'bad.json')
    if (kind === 'json') writeFileSync(path, '{bad')
    if (kind === 'version') writeFileSync(path, '{"version":2,"record":{"value":3}}')
    if (kind === 'envelope') writeFileSync(path, '{"version":1}')
    if (kind === 'unexpected-table') mkdirSync(join(root, 'alien'))
    if (kind === 'unknown-file') writeFileSync(join(dir, 'junk.txt'), 'junk')
    if (kind === 'symlink') symlinkSync(join(dir, 'good.json'), path)
    if (kind === 'table-symlink') symlinkSync(dir, join(root, 'rules'))
    if (kind === 'bad-key') writeFileSync(join(dir, 'bad:key.json'), '{}')
    if (kind === 'nested') mkdirSync(path)
    if (kind === 'intent') writeFileSync(join(root, 'intent.json'), '{}')
    await assert.rejects(openStore(createStrictStorageDomain(root)), undefined, kind)
    if (kind === 'json') assert.equal(readFileSync(path, 'utf8'), '{bad')
  }
})

test('清单拒绝记录缺失、新增、被改动以及表目录缺失', async t => {
  for (const kind of ['deleted', 'added', 'changed', 'table-deleted']) {
    const root = fixture(t); ready(root); row(root, 'meta', 'one', { value: 1 })
    const path = join(root, 'meta', 'one.json')
    if (kind === 'deleted') unlinkSync(path)
    if (kind === 'added') writeFileSync(join(root, 'meta', 'extra.json'), '{"version":1,"record":2}')
    if (kind === 'changed') writeFileSync(path, '{"version":1,"record":2}')
    if (kind === 'table-deleted') renameSync(join(root, 'meta'), join(root, 'removed'))
    await assert.rejects(openStore(createStrictStorageDomain(root)), undefined, kind)
  }
})

test('根路径必须明确规范真实存在；锁竞争拒绝，不覆盖坏记录', async t => {
  const root = fixture(t); ready(root); row(root, 'meta', 'one', { value: 1 })
  assert.throws(() => createStrictStorageDomain('relative'))
  assert.throws(() => createStrictStorageDomain(`${root}/../${root.split('/').at(-1)}`))
  const domain = await createStrictStorageDomain(root).open(WORKBENCH_DOMAIN)
  await assert.rejects(createStrictStorageDomain(root).open(WORKBENCH_DOMAIN), { code: 'OWNER_EXISTS' })
  const path = join(root, 'meta', 'one.json')
  writeFileSync(path, '{bad')
  await assert.rejects(domain.table('meta').put('one', { value: 2 }))
  assert.equal(readFileSync(path, 'utf8'), '{bad')
  await assert.rejects(domain.close(), { code: 'UNKNOWN_STATE' })
  assert.equal(existsSync(join(root, 'owner.lock')), true)
})

test('文件内容损坏时禁止删除并保留原字节', async t => {
  const root = fixture(t); ready(root); row(root, 'meta', 'one', { value: 1 })
  const domain = await createStrictStorageDomain(root).open(WORKBENCH_DOMAIN)
  const table = domain.table('meta'), path = join(root, 'meta', 'one.json')
  writeFileSync(path, '{broken')
  await assert.rejects(table.delete('one'))
  assert.equal(readFileSync(path, 'utf8'), '{broken')
  await assert.rejects(domain.close())
})

test('锁丢失或表目录被替换时，写入及关闭必须失败', async t => {
  for (const kind of ['lock', 'table']) {
    const root = fixture(t); ready(root); row(root, 'meta', 'one', { value: 1 })
    const domain = await createStrictStorageDomain(root).open(WORKBENCH_DOMAIN)
    const table = domain.table('meta')
    if (kind === 'lock') writeFileSync(join(root, 'owner.lock'), 'foreign')
    else { renameSync(join(root, 'meta'), join(root, 'old')); mkdirSync(join(root, 'meta')) }
    await assert.rejects(table.put('one', { value: 2 }))
    await assert.rejects(domain.close())
  }
})

test('打开期间读取错误直接失败，释放锁后仍不覆盖记录', async t => {
  const root = fixture(t); ready(root); row(root, 'meta', 'one', { value: 1 })
  const moduleUrl = pathToFileURL(join(import.meta.dirname, '../../src/storage/strict-storage.js')).href
  const storeUrl = pathToFileURL(join(import.meta.dirname, '../../src/storage/store.js')).href
  const code = `
    import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
    const [url, specUrl, root] = process.argv.slice(1); const original = fs.openSync;
    fs.openSync = function(path, ...args) { if (typeof path === 'string' && path.endsWith('/one.json')) throw Object.assign(new Error('injected EACCES'), { code:'EACCES' }); return original(path, ...args) }; syncBuiltinESMExports();
    const { createStrictStorageDomain } = await import(url); const { WORKBENCH_DOMAIN } = await import(specUrl);
    try { await createStrictStorageDomain(root).open(WORKBENCH_DOMAIN); process.exitCode = 2 } catch (e) { if (e.code !== 'EACCES') throw e }
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', code, moduleUrl, storeUrl, root], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(existsSync(join(root, 'owner.lock')), false)
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'meta', 'one.json'), 'utf8')), { version: 1, record: { value: 1 } })
})

test('关闭时释放锁失败明确报告持久性不确定', async t => {
  const root = fixture(t); ready(root)
  const moduleUrl = pathToFileURL(join(import.meta.dirname, '../../src/storage/strict-storage.js')).href
  const storeUrl = pathToFileURL(join(import.meta.dirname, '../../src/storage/store.js')).href
  const code = `
    import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
    const [url, specUrl, root] = process.argv.slice(1); const { createStrictStorageDomain } = await import(url); const { WORKBENCH_DOMAIN } = await import(specUrl);
    const domain = await createStrictStorageDomain(root).open(WORKBENCH_DOMAIN);
    fs.fsyncSync = () => { throw Object.assign(new Error('injected close'), { code: 'EIO' }) }; syncBuiltinESMExports();
    try { await domain.close(); process.exitCode = 2 } catch (e) { if (e.code !== 'CLOSE_FAILED' || !e.commitUncertain || e.lockMayRemain !== false) throw e }
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', code, moduleUrl, storeUrl, root], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
})

test('intent、记录发布、清单发布阶段故障均保留锁并停止，离线重开不跳过残留', async t => {
  const moduleUrl = pathToFileURL(join(import.meta.dirname, '../../src/storage/strict-storage.js')).href
  const storeUrl = pathToFileURL(join(import.meta.dirname, '../../src/storage/store.js')).href
  const code = `
    import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
    const [url, specUrl, root, stage] = process.argv.slice(1);
    const { createStrictStorageDomain } = await import(url); const { WORKBENCH_DOMAIN } = await import(specUrl);
    const domain = await createStrictStorageDomain(root).open(WORKBENCH_DOMAIN);
    const originalRename = fs.renameSync, originalUnlink = fs.unlinkSync, originalFsync = fs.fsyncSync;
    if (stage === 'intent') fs.fsyncSync = function(fd) { throw Object.assign(new Error('injected intent'), { code: 'EIO' }) };
    if (stage === 'record') fs.renameSync = function(a, b) { if (b.endsWith('/one.json')) throw Object.assign(new Error('injected record'), { code: 'EIO' }); return originalRename(a,b) };
    if (stage === 'manifest') fs.renameSync = function(a, b) { if (b.endsWith('/manifest.json')) throw Object.assign(new Error('injected manifest'), { code: 'EIO' }); return originalRename(a,b) };
    if (stage === 'cleanup') fs.unlinkSync = function(a) { if (a.endsWith('/intent.json')) throw Object.assign(new Error('injected cleanup'), { code: 'EIO' }); return originalUnlink(a) };
    syncBuiltinESMExports();
    try { await domain.table('meta').put('one', { value: 2 }); process.exitCode = 2 }
    catch (e) { if (e.code !== 'UNKNOWN_STATE' || !e.commitUncertain || !e.lockMayRemain) throw e; }
    fs.fsyncSync = originalFsync; fs.renameSync = originalRename; fs.unlinkSync = originalUnlink; syncBuiltinESMExports();
    try { await domain.close(); process.exitCode = 3 } catch (e) { if (e.code !== 'UNKNOWN_STATE') throw e }
  `
  for (const stage of ['intent', 'record', 'manifest', 'cleanup']) {
    const root = fixture(t); ready(root); row(root, 'meta', 'one', { value: 1 })
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', code, moduleUrl, storeUrl, root, stage], { encoding: 'utf8' })
    assert.equal(result.status, 0, `${stage}: ${result.stderr}`)
    assert.equal(existsSync(join(root, 'owner.lock')), true, stage)
    assert.equal(existsSync(join(root, 'intent.json')), true, stage)
    // Simulate an operator releasing only the abandoned lock: residue still blocks opening.
    unlinkSync(join(root, 'owner.lock'))
    await assert.rejects(createStrictStorageDomain(root).open(WORKBENCH_DOMAIN), undefined, stage)
  }
})
