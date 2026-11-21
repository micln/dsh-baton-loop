/**
 * "Restart DSH" from the panel (development mode only).
 *
 * A terminal-launched `dsh web` has no supervisor and the old process cannot
 * hand its listening socket over, so this spawns a small detached shim that
 * waits for the port to stop answering, relaunches the exact same command line,
 * and only then lets this process exit.
 *
 * Extracted from index.js; behaviour is unchanged.
 */
import { spawn } from 'node:child_process'

/** Milliseconds between answering a restart and dropping this process. */
const RESTART_EXIT_MS = 400

/**
 * Detached relaunch shim, run as `node -e <this>` by {@link restartHost}.
 *
 * The old process holds the listening socket until it exits, so the replacement
 * cannot simply be spawned first: this waits here (polling the port from the
 * panel's own origin) until the old listener stops answering, then starts the
 * same command line detached from the dying one. Kept as source text on purpose
 * — it must run without this package's module graph, which is half the point of
 * restarting.
 */
const RESTART_WAITER = `
const net = require('node:net')
const { spawn } = require('node:child_process')
const [execPath, argvJson, portText] = process.argv.slice(1)
const argv = JSON.parse(argvJson)
const port = Number(portText)
const free = () => new Promise(resolve => {
  if (!(port > 0)) {
    resolve(true)
    return
  }
  const socket = net.connect(port, '127.0.0.1')
  socket.once('connect', () => {
    socket.destroy()
    resolve(false)
  })
  socket.once('error', () => {
    socket.destroy()
    resolve(true)
  })
})
const loop = async () => {
  while (!await free()) await new Promise(resolve => setTimeout(resolve, 100))
  spawn(execPath, argv, { detached: true, stdio: 'ignore' }).unref()
}
loop()
`

/**
 * @param {{config: object, runtime: object}} deps plugin config and runtime.
 * @param {number} port port the panel was served from; the shim waits for it.
 * @returns {{restarted: boolean, reason: string}} whether a restart was started, plus why not.
 */
export function restartHost({ config, runtime }, port) {
  if (config.devMode !== true) return { restarted: false, reason: 'not-dev' }
  if (runtime.restarting === true) return { restarted: false, reason: 'already-restarting' }
  const argv = [...process.execArgv, ...process.argv.slice(1)]
  const waitFor = typeof port === 'number' && Number.isFinite(port) && port > 0 ? port : 0
  try {
    const shim = spawn(process.execPath, ['-e', RESTART_WAITER, process.execPath, JSON.stringify(argv), String(waitFor)], {
      detached: true,
      stdio: 'ignore',
    })
    shim.unref()
  } catch (error) {
    return { restarted: false, reason: error instanceof Error ? error.message : String(error) }
  }
  runtime.restarting = true
  // Give the gateway a moment to flush this response before the process goes.
  setTimeout(() => process.exit(0), RESTART_EXIT_MS)
  return { restarted: true, reason: '' }
}
