import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { mergeSettings, removeProjectSettings } from '../../src/storage/settings.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { SETTINGS_FIELDS, normalizeSettings, projectFields, readProjectSettings, writeProjectSettings } from '../../src/storage/settings.js'

test('project settings use .baton and do not read the legacy file', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-settings-'))
  mkdirSync(join(root, '.agents'))
  writeFileSync(join(root, '.agents', 'baton-loop.json'), JSON.stringify({ version: 1, settings: { agentLoadDefault: 9 } }))
  const read = readProjectSettings(root)
  assert.equal(read.path, join(realpathSync(root), '.baton', 'settings.json'))
  assert.deepEqual(read.values, {})
  assert.equal(read.exists, false)
  const saved = writeProjectSettings(root, { agentLoadDefault: 4 }, read.revision)
  assert.deepEqual(JSON.parse(readFileSync(saved.path, 'utf8')), { version: 1, settings: { agentLoadDefault: 4 } })
})

test('external edits since reading cause a conflict and remain untouched', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-settings-'))
  let read = readProjectSettings(root)
  writeProjectSettings(root, { agentLoadDefault: 4 }, read.revision)
  read = readProjectSettings(root)
  const external = '{"version":1,"settings":{"agentLoadDefault":8}}\n'
  writeFileSync(read.path, external)
  assert.throws(() => writeProjectSettings(root, { agentLoadDefault: 5 }, read.revision), /changed/i)
  assert.equal(readFileSync(read.path, 'utf8'), external)
})

test('only project fields override globals and clearing retains an empty settings file with backup', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-settings-'))
  let read = readProjectSettings(root)
  let saved = writeProjectSettings(root, { agentLoadDefault: 4 }, read.revision)
  assert.deepEqual(JSON.parse(readFileSync(saved.path, 'utf8')).settings, { agentLoadDefault: 4 })
  assert.deepEqual(mergeSettings({ agentLoadDefault: 2, devMode: false }, readProjectSettings(root).values), { agentLoadDefault: 4, devMode: false })
  chmodSync(saved.path, 0o640)
  read = readProjectSettings(root)
  const original = readFileSync(saved.path, 'utf8')
  const backup = removeProjectSettings(root, read.revision)
  assert.equal(readFileSync(backup, 'utf8'), original)
  if (process.platform !== 'win32') {
    assert.equal(statSync(saved.path).mode & 0o777, 0o640)
    assert.equal(statSync(backup).mode & 0o777, 0o640)
  }
  assert.deepEqual(JSON.parse(readFileSync(saved.path, 'utf8')), { version: 1, settings: {} })
  assert.deepEqual(mergeSettings({ agentLoadDefault: 2 }, readProjectSettings(root).values), { agentLoadDefault: 2 })
})

test('invalid and unsupported existing data is reported or protected from overwrite', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-settings-'))
  mkdirSync(join(root, '.baton'))
  const path = join(root, '.baton', 'settings.json')
  for (const invalid of ['{', '{"version":2,"settings":{}}', '{"version":1,"settings":null}', '{"version":1,"settings":{"agentLoadDefault":999}}']) {
    writeFileSync(path, invalid)
    const read = readProjectSettings(root)
    assert.match(read.error, /unreadable settings file/)
    assert.throws(() => writeProjectSettings(root, {}), /read settings before writing/)
    assert.equal(readFileSync(path, 'utf8'), invalid)
  }
  for (const existing of [
    '{"version":1,"settings":{"future":42}}',
    '{"version":1,"settings":{"devMode":true}}',
    '{"version":1,"settings":{},"extra":"keep me"}',
  ]) {
    writeFileSync(path, existing)
    const read = readProjectSettings(root)
    assert.match(read.error, /unsupported|invalid/i)
    assert.throws(() => writeProjectSettings(root, {}), /read settings before writing/)
    assert.equal(readFileSync(path, 'utf8'), existing)
  }
})

test('refuses unsafe paths and occupied lock without touching user files', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-settings-'))
  const outside = mkdtempSync(join(tmpdir(), 'baton-outside-'))
  const secret = join(outside, 'settings.json')
  writeFileSync(secret, 'outside')
  if (process.platform !== 'win32') {
    symlinkSync(outside, join(root, '.baton'))
    assert.match(readProjectSettings(root).error, /unsafe/)
    assert.throws(() => writeProjectSettings(root, {}, 'missing'), /unsafe/)
    assert.equal(readFileSync(secret, 'utf8'), 'outside')
  }

  const root2 = mkdtempSync(join(tmpdir(), 'baton-settings-'))
  mkdirSync(join(root2, '.baton'))
  const path = join(root2, '.baton', 'settings.json')
  if (process.platform !== 'win32') {
    symlinkSync(secret, path)
    assert.ok(readProjectSettings(root2).error)
    assert.throws(() => writeProjectSettings(root2, {}, 'missing'))
    assert.ok(lstatSync(path).isSymbolicLink())
    assert.equal(readFileSync(secret, 'utf8'), 'outside')
  }

  const root3 = mkdtempSync(join(tmpdir(), 'baton-settings-'))
  const read = readProjectSettings(root3)
  mkdirSync(join(root3, '.baton'))
  writeFileSync(`${read.path}.lock`, 'another owner')
  assert.throws(() => writeProjectSettings(root3, {}, read.revision), /EEXIST/)
  assert.equal(readFileSync(`${read.path}.lock`, 'utf8'), 'another owner')
})

test('a separate process cannot write through an occupied lock', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-settings-'))
  const initial = readProjectSettings(root)
  mkdirSync(join(root, '.baton'))
  const lock = `${initial.path}.lock`
  writeFileSync(lock, 'held by another process')
  const script = `import { writeProjectSettings } from '../../src/storage/settings.js'; try { writeProjectSettings(process.argv[1], {}, 'missing'); process.exit(2) } catch (e) { if (e.code !== 'EEXIST') { console.error(e); process.exit(3) } }`
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, root], { cwd: new URL('.', import.meta.url), encoding: 'utf8' })
  assert.equal(child.status, 0, child.stderr)
  assert.equal(readFileSync(lock, 'utf8'), 'held by another process')
  assert.equal(readProjectSettings(root).exists, false)
})

test('rejects invalid write input instead of clearing existing overrides', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-settings-'))
  const initial = readProjectSettings(root)
  const saved = writeProjectSettings(root, { agentLoadDefault: 4 }, initial.revision)
  const old = readFileSync(saved.path, 'utf8')
  for (const values of [null, [], 'bad', { agentLoadDefault: 999 }, { autoAssignRol: 'none' }, { devMode: true }]) {
    const read = readProjectSettings(root)
    assert.throws(() => writeProjectSettings(root, values, read.revision), /invalid|unsupported/i)
    assert.equal(readFileSync(saved.path, 'utf8'), old)
  }
})

test('a previously observed baton directory disappearing is reported', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-settings-'))
  const read = readProjectSettings(root)
  writeProjectSettings(root, { agentLoadDefault: 4 }, read.revision)
  assert.equal(readProjectSettings(root).values.agentLoadDefault, 4)
  renameSync(join(root, '.baton'), join(root, '.baton-moved'))
  const result = readProjectSettings(root)
  assert.match(result.error, /directory|disappear/i)
  assert.throws(() => writeProjectSettings(root, {}), /read settings before writing/)
})

test('lock initialization and cleanup failures are reported without concealing commit state', () => {
  for (const fault of ['lock-write', 'release', 'both']) {
    const root = mkdtempSync(join(tmpdir(), 'baton-settings-'))
    const script = `
      import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
      const write = fs.writeFileSync, unlink = fs.unlinkSync;
      fs.writeFileSync = function (file, data, ...rest) {
        if (typeof file === 'number' && typeof data === 'string' && /^[0-9a-f-]{36}$/.test(data) && process.argv[2] !== 'release') {
          write.call(this, file, data.slice(0, 4), ...rest); throw new Error('injected lock write');
        }
        return write.call(this, file, data, ...rest);
      };
      fs.unlinkSync = function (path) {
        if (String(path).endsWith('.lock') && process.argv[2] !== 'lock-write') throw new Error('injected cleanup');
        return unlink.call(this, path);
      };
      syncBuiltinESMExports();
      const { readProjectSettings, writeProjectSettings } = await import('../../src/storage/settings.js');
      const read = readProjectSettings(process.argv[1]);
      try { writeProjectSettings(process.argv[1], { agentLoadDefault: 4 }, read.revision); process.exit(2) }
      catch (e) { console.log(e.message) }
    `
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, root, fault], { cwd: new URL('.', import.meta.url), encoding: 'utf8' })
    assert.equal(child.status, 0, child.stderr)
    const path = join(realpathSync(root), '.baton', 'settings.json')
    if (fault !== 'release') assert.match(child.stdout, /injected lock write/)
    if (fault !== 'lock-write') assert.match(child.stdout, /injected cleanup/)
    if (fault === 'lock-write') assert.throws(() => lstatSync(`${path}.lock`), { code: 'ENOENT' })
    if (fault === 'release') {
      assert.match(child.stdout, /may have been replaced|committed/i)
      assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).settings, { agentLoadDefault: 4 })
    }
  }
})

test('first install refuses an external file created at the installation boundary', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-settings-'))
  const script = `
    import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
    const rename = fs.renameSync, link = fs.linkSync;
    const external = '{"version":1,"settings":{"agentLoadDefault":8}}';
    for (const [name, operation] of [['renameSync', rename], ['linkSync', link]]) {
      fs[name] = function (source, target) {
        fs.writeFileSync(target, external, { flag: 'wx' });
        return operation.call(this, source, target);
      };
    }
    syncBuiltinESMExports();
    const { readProjectSettings, writeProjectSettings } = await import('../../src/storage/settings.js');
    const read = readProjectSettings(process.argv[1]);
    try { writeProjectSettings(process.argv[1], { agentLoadDefault: 4 }, read.revision); process.exit(2) }
    catch (error) { console.log(error.message) }
  `
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, root], { cwd: new URL('.', import.meta.url), encoding: 'utf8' })
  assert.equal(child.status, 0, child.stderr)
  assert.match(child.stdout, /changed|conflict/i)
  assert.deepEqual(JSON.parse(readFileSync(join(root, '.baton', 'settings.json'), 'utf8')).settings, { agentLoadDefault: 8 })
})

test('durable writes sync data and directories, and report injected failures', () => {
  // Windows has no directory fsync; only data/backup file barriers remain.
  const dirPhases = process.platform === 'win32' ? [] : ['backup-dir', 'commit-dir', 'cleanup-dir']
  for (const fault of [...(process.platform === 'win32' ? ['none', 'backup', 'temp'] : ['none', 'root', 'backup', 'temp']), ...dirPhases]) {
    const root = mkdtempSync(join(tmpdir(), 'baton-settings-'))
    const script = `
      import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module'; import { join } from 'node:path';
      const root = fs.realpathSync(process.argv[1]), fault = process.argv[2], dir = join(root, '.baton'), path = join(dir, 'settings.json');
      if (fault !== 'root') { fs.mkdirSync(dir); fs.writeFileSync(path, '{"version":1,"settings":{"agentLoadDefault":2}}'); }
      const originals = { openSync: fs.openSync, fsyncSync: fs.fsyncSync, closeSync: fs.closeSync, renameSync: fs.renameSync, linkSync: fs.linkSync, unlinkSync: fs.unlinkSync };
      const files = new Map(), trace = []; let backup = false, committed = false, lockRemoved = false, failed = false;
      fs.openSync = function (file, ...args) { const fd = originals.openSync.call(this, file, ...args); files.set(fd, String(file)); return fd };
      fs.closeSync = function (fd) { files.delete(fd); return originals.closeSync.call(this, fd) };
      fs.fsyncSync = function (fd) {
        const file = files.get(fd); let phase = file === root ? 'root' : file?.includes('.backup-') ? 'backup' : file?.includes('.tmp-') ? 'temp' : file === dir && lockRemoved ? 'cleanup-dir' : file === dir && committed ? 'commit-dir' : file === dir && backup ? 'backup-dir' : 'other';
        trace.push(phase); if (!failed && phase === fault) { failed = true; throw new Error('injected ' + fault) }
        return originals.fsyncSync.call(this, fd);
      };
      fs.renameSync = function (...args) { trace.push('install'); const result = originals.renameSync.apply(this, args); committed = true; return result };
      fs.linkSync = function (...args) { trace.push('install'); const result = originals.linkSync.apply(this, args); committed = true; return result };
      fs.unlinkSync = function (file) { const result = originals.unlinkSync.call(this, file); if (String(file).endsWith('.lock')) { lockRemoved = true; trace.push('unlock') } return result };
      const open = fs.openSync; fs.openSync = function (file, ...args) { const fd = open.call(this, file, ...args); if (String(file).includes('.backup-')) backup = true; return fd };
      syncBuiltinESMExports(); const { readProjectSettings, writeProjectSettings } = await import('../../src/storage/settings.js');
      const read = readProjectSettings(root); let error = ''; try { writeProjectSettings(root, { agentLoadDefault: 4 }, read.revision) } catch (e) { error = e.message }
      console.log(JSON.stringify({ trace, error, value: fs.existsSync(path) ? JSON.parse(fs.readFileSync(path, 'utf8')).settings.agentLoadDefault : null, backups: fs.existsSync(dir) ? fs.readdirSync(dir).filter(x => x.includes('.backup-')).length : 0 }));
    `
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, root, fault], { cwd: new URL('.', import.meta.url), encoding: 'utf8' })
    assert.equal(child.status, 0, child.stderr)
    const { trace, error, value, backups } = JSON.parse(child.stdout)
    if (fault === 'none') {
      assert.equal(error, '')
      for (const phase of ['backup', ...dirPhases, 'temp', 'install', 'unlock']) assert.ok(trace.includes(phase), `${phase}: ${trace}`)
      if (process.platform !== 'win32') {
        assert.ok(trace.indexOf('backup') < trace.indexOf('backup-dir') && trace.indexOf('backup-dir') < trace.indexOf('install'))
        assert.ok(trace.indexOf('temp') < trace.indexOf('install') && trace.indexOf('install') < trace.indexOf('commit-dir'))
        assert.ok(trace.indexOf('unlock') < trace.indexOf('cleanup-dir'))
      } else {
        assert.ok(trace.indexOf('backup') < trace.indexOf('install') && trace.indexOf('temp') < trace.indexOf('install') && trace.indexOf('install') < trace.indexOf('unlock'))
      }
    } else {
      assert.match(error, new RegExp('injected ' + fault))
      if (fault === 'commit-dir' || fault === 'cleanup-dir') {
        assert.match(error, /may have been replaced/i)
        assert.equal(value, 4)
      } else assert.equal(value, fault === 'root' ? null : 2)
      if (fault !== 'root') assert.equal(backups, 1)
    }
  }
})

test('implicit and explicit revisions reject changes and unread baselines', () => {
  const root = mkdtempSync(join(tmpdir(), 'baton-settings-'))
  assert.throws(() => writeProjectSettings(root, {}), /read settings before writing/)
  const initial = readProjectSettings(root)
  writeProjectSettings(root, { agentLoadDefault: 4 })
  assert.throws(() => writeProjectSettings(root, {}, initial.revision), /changed/)
  const read = readProjectSettings(root)
  writeFileSync(read.path, '{"version":1,"settings":{"agentLoadDefault":7}}')
  assert.throws(() => writeProjectSettings(root, {}), /changed/)
})

test('review knobs are project-overridable, shown in the panel, and survive a save that omits them', async () => {
  const { keepUnlistedSettings, panelFields } = await import('../../src/storage/settings.js')
  assert.deepEqual(normalizeSettings({ autoReviewer: ' verifier ', humanFinalAcceptance: 'false', reviewerDifferentModel: true }),
    { autoReviewer: 'verifier', humanFinalAcceptance: false, reviewerDifferentModel: true })
  for (const key of ['autoReviewer', 'humanFinalAcceptance', 'reviewerDifferentModel', 'requireCiPass', 'worktreeMode']) {
    assert.equal(projectFields().includes(key), true)
    assert.equal(panelFields().some(field => field.key === key), true, `${key} is rendered by the settings tab`)
  }
  assert.equal(panelFields().length, SETTINGS_FIELDS.length, 'no field is file-only any more')
  const stored = { autoReviewer: 'verifier', reliveLimit: 5 }
  // An older panel bundle that does not send a field yet must not wipe it.
  assert.deepEqual(keepUnlistedSettings({ reliveLimit: 7 }, { reliveLimit: '7' }, stored), { reliveLimit: 7, autoReviewer: 'verifier' })
  assert.deepEqual(keepUnlistedSettings({}, { autoReviewer: '', reliveLimit: '' }, stored), {}, 'an explicit clear still clears')
  assert.deepEqual(keepUnlistedSettings({ autoReviewer: 'none' }, { autoReviewer: 'none' }, stored), { autoReviewer: 'none', reliveLimit: 5 }, '"none" is a written off, not a clear')
})

test('worktreeMode is a per-project enum that defaults to off', async () => {
  const { normalizeSettings, projectFields } = await import('../../src/storage/settings.js')
  const { normalizeConfig } = await import('../../src/host/plugin-config.js')
  assert.equal(normalizeConfig({}).worktreeMode, 'off')
  assert.equal(normalizeConfig({ worktreeMode: 'bogus' }).worktreeMode, 'off')
  assert.ok(projectFields().includes('worktreeMode'))
  assert.deepEqual(normalizeSettings({ worktreeMode: ' per-issue ' }), { worktreeMode: 'per-issue' })
  assert.deepEqual(normalizeSettings({ worktreeMode: 'always' }), {})
})

test('requireCiPass is a per-project bool, off by default, shown in the panel', async () => {
  const { normalizeSettings, projectFields, panelFields } = await import('../../src/storage/settings.js')
  const { normalizeConfig } = await import('../../src/host/plugin-config.js')
  assert.equal(normalizeConfig({}).requireCiPass, false)
  assert.equal(normalizeConfig({ requireCiPass: 'yes' }).requireCiPass, false, 'only an explicit true turns the gate on')
  assert.equal(normalizeConfig({ requireCiPass: true }).requireCiPass, true)
  assert.ok(projectFields().includes('requireCiPass'))
  assert.equal(panelFields().find(field => field.key === 'requireCiPass').kind, 'bool')
  assert.deepEqual(normalizeSettings({ requireCiPass: 'true' }), { requireCiPass: true })
})
