import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { acquireDomainOwner } from '../../src/storage/domain-owner.js'

function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'baton-owner-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return { dir, lock: join(dir, 'owner.lock') }
}

const moduleUrl = pathToFileURL(join(import.meta.dirname, '../../src/storage/domain-owner.js')).href
function child(code, ...args) {
  return spawnSync(process.execPath, ['--input-type=module', '-e', code, moduleUrl, ...args], { encoding: 'utf8' })
}

test('exclusive across processes; corrupt lock files are never reclaimed', t => {
  const { lock } = fixture(t)
  const owner = acquireDomainOwner(lock)
  assert.equal(owner.verify(), true)
  const attempt = child(`const { acquireDomainOwner } = await import(process.argv[1]); try { acquireDomainOwner(process.argv[2]); process.exitCode = 2 } catch (e) { console.log(e.code) }`, lock)
  assert.equal(attempt.status, 0, attempt.stderr)
  assert.equal(attempt.stdout.trim(), 'OWNER_EXISTS')
  owner.release()
  writeFileSync(lock, 'corrupt stale lock')
  assert.throws(() => acquireDomainOwner(lock), { code: 'OWNER_EXISTS' })
  assert.equal(readFileSync(lock, 'utf8'), 'corrupt stale lock')
})

test('dead local and 0.1.0 legacy locks are reclaimed; live and foreign locks are not', t => {
  const { lock } = fixture(t)
  const first = acquireDomainOwner(lock)
  first.release()
  const dead = spawnSync(process.execPath, ['-e', 'process.exit(0)']).pid

  // 0.1.0 wrote no host field, and failed Windows init left exactly this shape.
  writeFileSync(lock, JSON.stringify({ version: 1, token: 'legacy-dead', pid: dead }) + '\n')
  if (process.platform === 'win32') {
    const second = acquireDomainOwner(lock)
    assert.equal(second.verify(), true)
    assert.equal(JSON.parse(readFileSync(lock, 'utf8')).host, hostname())
    second.release()
  } else {
    assert.throws(() => acquireDomainOwner(lock), { code: 'OWNER_EXISTS' })
  }

  writeFileSync(lock, JSON.stringify({ version: 1, token: 'dead-local', pid: dead, host: hostname() }) + '\n')
  const third = acquireDomainOwner(lock)
  assert.equal(third.verify(), true)
  third.release()

  writeFileSync(lock, JSON.stringify({ version: 1, token: 'live', pid: process.pid, host: hostname() }) + '\n')
  assert.throws(() => acquireDomainOwner(lock), { code: 'OWNER_EXISTS' })

  writeFileSync(lock, JSON.stringify({ version: 1, token: 'foreign', pid: dead, host: 'another-host' }) + '\n')
  assert.throws(() => acquireDomainOwner(lock), { code: 'OWNER_EXISTS' })
  assert.equal(JSON.parse(readFileSync(lock, 'utf8')).token, 'foreign')
})

test('requires a normalized absolute path and existing canonical parent', t => {
  const { dir, lock } = fixture(t)
  assert.throws(() => acquireDomainOwner('owner.lock'), { code: 'INVALID_LOCK_PATH' })
  assert.throws(() => acquireDomainOwner(`${dir}/../${dir.split('/').at(-1)}/owner.lock`), { code: 'INVALID_LOCK_PATH' })
  assert.throws(() => acquireDomainOwner(join(dir, 'missing', 'owner.lock')), { code: 'ENOENT' })
  const link = join(dir, 'link')
  if (process.platform !== 'win32') {
    symlinkSync(dir, link)
    assert.throws(() => acquireDomainOwner(join(link, 'owner.lock')), { code: 'UNSAFE_LOCK_PATH' })
  }
  mkdirSync(lock)
  assert.throws(() => acquireDomainOwner(lock), { code: 'OWNER_EXISTS' })
})

test('corruption, replacement, and parent replacement fail closed without deleting other locks', t => {
  for (const kind of process.platform === 'win32' ? ['corrupt', 'replace', 'clone', 'parent'] : ['corrupt', 'replace', 'clone', 'symlink', 'parent']) {
    const { dir, lock } = fixture(t)
    const parent = join(dir, 'data')
    mkdirSync(parent)
    const target = join(parent, 'owner.lock')
    const owner = acquireDomainOwner(target)
    if (kind === 'corrupt') writeFileSync(target, 'bad')
    if (kind === 'replace' || kind === 'clone' || kind === 'symlink') {
      const original = readFileSync(target, 'utf8')
      renameSync(target, join(parent, 'old'))
      if (kind === 'replace') writeFileSync(target, 'other')
      else if (kind === 'clone') writeFileSync(target, original)
      else { writeFileSync(lock, 'other'); symlinkSync(lock, target) }
    }
    if (kind === 'parent') { renameSync(parent, join(dir, 'old-parent')); mkdirSync(parent); writeFileSync(target, 'other') }
    assert.throws(() => owner.verify(), { code: 'OWNER_CONFLICT' })
    assert.throws(() => owner.release(), error => error.code === 'OWNER_RELEASE_FAILED' && error.lockMayRemain && error.commitUncertain)
    if (kind === 'clone') assert.equal(readFileSync(target, 'utf8'), readFileSync(join(parent, 'old'), 'utf8'))
    else assert.equal(readFileSync(target, 'utf8'), kind === 'corrupt' ? 'bad' : 'other')
  }
})

test('large inode and device identities retain precision for locks and parents', t => {
  const code = `
    import fs from 'node:fs'; import { dirname } from 'node:path'; import { syncBuiltinESMExports } from 'node:module';
    const [url, path, kind, field] = process.argv.slice(1); const parent = dirname(path);
    const originalLstat = fs.lstatSync, originalFstat = fs.fstatSync;
    const base = 9007199254740992n; let changed = false;
    function setIdentity(stats, options, different) {
      const value = base + (different ? 1n : 0n);
      stats[field] = options?.bigint ? value : Number(value);
      return stats;
    }
    fs.lstatSync = function(name, options) {
      const stats = originalLstat(name, options);
      return name === (kind === 'parent' ? parent : path) ? setIdentity(stats, options, changed) : stats;
    };
    fs.fstatSync = function(fd, options) {
      const stats = originalFstat(fd, options);
      return kind === 'lock' ? setIdentity(stats, options, false) : stats;
    };
    syncBuiltinESMExports(); const { acquireDomainOwner } = await import(url);
    const owner = acquireDomainOwner(path); owner.verify(); changed = true;
    try { owner.verify(); process.exitCode = 2 } catch (e) {
      if (e.code !== 'OWNER_CONFLICT') throw e;
      try { owner.release(); process.exitCode = 3 } catch (releaseError) {
        if (releaseError.code !== 'OWNER_RELEASE_FAILED' || !fs.existsSync(path)) throw releaseError;
      }
    }
  `
  for (const kind of ['parent', 'lock']) {
    for (const field of ['ino', 'dev']) {
      const { lock } = fixture(t)
      const result = child(code, lock, kind, field)
      assert.equal(result.status, 0, `${kind} ${field}: ${result.stderr}`)
    }
  }
})

test('initialization and release faults report uncertain state and preserve locks', t => {
  const { lock } = fixture(t)
  const code = `
    import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
    const [url, path, stage] = process.argv.slice(1);
    const original = fs.fsyncSync; let directorySyncs = 0;
    fs.fsyncSync = function(fd) {
      const directory = fs.fstatSync(fd).isDirectory();
      if (directory) directorySyncs += 1;
      if ((stage === 'init' && !directory) || (stage === 'release' && directory && directorySyncs === 2)) {
        throw Object.assign(new Error('injected'), { code: 'EIO' });
      }
      return original(fd);
    };
    syncBuiltinESMExports(); const { acquireDomainOwner } = await import(url);
    try { const owner = acquireDomainOwner(path); owner.release(); process.exitCode = 2 }
    catch (e) { console.log(JSON.stringify({ code: e.code, lockMayRemain: e.lockMayRemain, commitUncertain: e.commitUncertain, released: e.released, exists: fs.existsSync(path) })) }
  `
  const init = child(code, lock, 'init')
  assert.equal(init.status, 0, init.stderr)
  assert.deepEqual(JSON.parse(init.stdout), { code: 'OWNER_ACQUIRE_FAILED', lockMayRemain: true, commitUncertain: true, exists: true })
  // The failed child is gone, so its uncertain local lock is reclaimed on the next start.
  const recovered = acquireDomainOwner(lock)
  recovered.release()
  const second = join(realpathSync(join(lock, '..')), 'second.lock')
  if (process.platform !== 'win32') {
    const released = child(code, second, 'release')
    assert.equal(released.status, 0, released.stderr)
    assert.deepEqual(JSON.parse(released.stdout), { code: 'OWNER_RELEASE_FAILED', lockMayRemain: false, commitUncertain: true, released: true, exists: false })
  }
})
