import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { posix } from 'node:path'

// 架构边界（docs/contributing/ARCHITECTURE.md）：宿主 API 与宿主词汇只能出现在适配层。
// 内核文件（不在 ALLOWED 里的运行时代码）不得出现任何宿主标记。
//
// ALLOWED 是棘轮，只许减不许增：
//   - 新增一个“允许”的文件 = 在代码评审里明确承认这条边界被破坏，PR 必须说明；
//   - 把某个文件迁出后，必须把它从 ALLOWED 删掉，否则下一条测试会失败；
//   - 已登记的文件不再含任何宿主标记时也必须删掉对应条目。
const ALLOWED = Object.freeze([
  // 浏览器侧的 DSH client 宿主接入（module loader / slots / layout / remote）。
  'web/client.dicts.js',
  'web/client.spec.js',
  'web/client.styles.js',
  'web/client.js',
  // 唯一的宿主适配器：Cordis / DSH 服务 → 端口对象。
  'host/host-dsh.js',
  // DSH 组合根：Cordis apply、ctx.effect/provide/set/plugin 与存储域打开。
  'index.js',
  // Typert Remote 面：import '@deepseek-ai/dsh-typert-protocol'。
  'host/service.js',
])

// 这些词只属于“宿主侧”；内核一旦出现就说明宿主形状漏了进来。
// 注释会先被剥掉，所以说明文字不受限；扫描的是代码与字符串字面量。
const HOST_MARKERS = Object.freeze([
  ['ctx', /\bctx\s*\./],
  ['@deepseek-ai/', /['"]@deepseek-ai\//],
  ['__ModuleLoader__', /__ModuleLoader__/],
  ['window', /\bwindow\s*\./],
  ['DSH 服务名', /['"](agentPresets|agentDefaultModel|sessionQuery|sessionPersistence|workspaceRegistry|agentTeams|webServer|mcpManager|workingDirectory|storageDomain)['"]/],
  ['DSH 事件名', /['"]agent\/(created|disposed)['"]/],
  ['Typert', /TypertRemoteService/],
])

// Scan the runtime source tree only; test helpers live under test/helpers/.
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

/** Remove comments but keep string/template literals (they carry real API names). */
function stripComments(source) {
  let out = ''
  let i = 0
  const stack = [{ kind: 'code' }]
  while (i < source.length) {
    const current = stack[stack.length - 1]
    const char = source[i]
    const next = source[i + 1]
    if (current.kind === 'template') {
      if (char === '\\') { out += char + (next ?? ''); i += 2; continue }
      if (char === '`') { stack.pop(); out += char; i += 1; continue }
      if (char === '$' && next === '{') { stack.push({ kind: 'expr', depth: 0 }); out += '${'; i += 2; continue }
      out += char
      i += 1
      continue
    }
    // code / template expression
    if (char === '/' && next === '/') {
      const newline = source.indexOf('\n', i)
      i = newline === -1 ? source.length : newline
      continue
    }
    if (char === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2)
      i = end === -1 ? source.length : end + 2
      continue
    }
    if (char === "'" || char === '"') {
      let j = i + 1
      while (j < source.length) {
        if (source[j] === '\\') { j += 2; continue }
        if (source[j] === char) break
        j += 1
      }
      out += source.slice(i, j + 1)
      i = j + 1
      continue
    }
    if (char === '`') { stack.push({ kind: 'template' }); out += char; i += 1; continue }
    if (current.kind === 'expr') {
      if (char === '{') current.depth += 1
      if (char === '}') {
        if (current.depth === 0) { stack.pop(); out += char; i += 1; continue }
        current.depth -= 1
      }
    }
    out += char
    i += 1
  }
  return out
}

const sources = new Map(files.map(name => [name, stripComments(readFileSync(new URL(name, dir), 'utf8'))]))

function markersIn(source) {
  return HOST_MARKERS.filter(([, re]) => re.test(source)).map(([label]) => label)
}

/** Static/dynamic relative imports, resolved to paths relative to src/. */
function relativeImports(name) {
  const specifiers = [...sources.get(name).matchAll(/(?:from\s+|import\s*\(\s*)['"](\.[^'"]+)['"]/g)].map(m => m[1])
  return specifiers.map(spec => posix.normalize(posix.join(posix.dirname(name), spec))).sort()
}

test('内核文件（不在 ALLOWED 的运行时代码）不得出现宿主标记', () => {
  const violations = []
  for (const name of files) {
    if (ALLOWED.includes(name)) continue
    const hits = markersIn(sources.get(name))
    if (hits.length === 0) continue
    violations.push(`${name}: ${hits.join(', ')}`)
  }
  assert.deepEqual(violations, [],
    '宿主 API/词汇漏进内核：请改为经 sockets/ports 传入（见 docs/contributing/ARCHITECTURE.md）；'
    + '只有 host-dsh.js 可以新增宿主调用（并同步更新本测试 ALLOWED 的评审说明）')
})

test('ALLOWED 是棘轮：每个登记文件仍然真的使用宿主（迁出后必须删掉条目）', () => {
  for (const name of ALLOWED) {
    assert.ok(files.includes(name), `ALLOWED 里的 ${name} 已不存在，请删除条目`)
    assert.ok(markersIn(sources.get(name)).length > 0,
      `${name} 不再含任何宿主标记，已迁出宿主层：请从 arch-boundary.test.js 的 ALLOWED 删除`)
  }
})

test('ALLOWED 里的文件就是全部宿主接触面', () => {
  assert.equal(new Set(ALLOWED).size, ALLOWED.length, 'ALLOWED 不得重复')
  const actual = files.filter(name => markersIn(sources.get(name)).length > 0)
  assert.deepEqual(actual, [...ALLOWED].sort(),
    '允许名单与真实宿主接触面不一致：内核新增了宿主调用，或某个允许文件已迁出')
})

test('依赖方向：只有组合根 index.js 可以 import host/host-dsh.js；适配器只依赖纯工具目录', () => {
  const importers = files.filter(name => relativeImports(name).includes('host/host-dsh.js'))
  assert.deepEqual(importers, ['index.js'])
  const adapterImports = relativeImports('host/host-dsh.js')
  assert.deepEqual(adapterImports, ['tools/tool-catalog.js'],
    'host/host-dsh.js 只能依赖纯工具目录；不允许 import 业务内核（避免反向依赖）')
})

test('tool-catalog.js 与内核模块不得 import host/host-dsh.js（单向依赖）', () => {
  for (const name of files) {
    if (ALLOWED.includes(name)) continue
    assert.ok(!relativeImports(name).includes('host/host-dsh.js'), `${name} 反向依赖了宿主适配器`)
  }
})
