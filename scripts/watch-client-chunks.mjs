// Keep the host's client bundle revision in sync while editing pure-data
// chunks. The host hashes only client.js; a chunk alone never triggers HMR, so
// when a sibling client.*.js chunk changes this watcher touches the main file
// after a short debounce. Usage: `npm run watch:client` in the repo checkout.
import { utimesSync, watch } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export function isClientChunk(name) {
  return typeof name === 'string' && /^client\.[\w.-]+\.js$/.test(name) && name !== 'client.js'
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url)
if (isMain) {
  const root = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), '..'))
  const webDir = join(root, 'src', 'web')
  const main = join(webDir, 'client.js')
  let timer
  let touches = 0
  const watcher = watch(webDir, (_event, name) => {
    if (!isClientChunk(name)) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      try {
        const now = new Date()
        utimesSync(main, now, now)
        touches += 1
        process.stdout.write(`[watch:client] ${name} changed; touched client.js (${touches})\n`)
      } catch (error) {
        process.stderr.write(`[watch:client] cannot touch client.js: ${error.message}\n`)
      }
    }, 80)
  })
  process.stdout.write(`[watch:client] watching ${webDir}/client.*.js chunks\n`)
  const stop = () => { clearTimeout(timer); watcher.close(); process.exit(0) }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
}
