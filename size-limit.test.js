import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'

// 单文件行数限制：>600 警告，>800 失败。
// 已超标的历史文件登记在 LEGACY（值 = 当前允许的最大行数），只许减不许增；
// 拆到 800 行以内后必须从 LEGACY 删掉对应条目。
const SOFT = 600
const HARD = 800
const LEGACY = {
  'client.js': 5083,
}

const dir = new URL('.', import.meta.url)
const files = readdirSync(dir).filter((f) => /\.(m?js)$/.test(f))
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
