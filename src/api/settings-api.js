/**
 * Settings layers: the global layer (stored in the `meta` table, folded into
 * the live config) and the per-project layer (`<workspace>/.baton/settings.json`,
 * overrides only), plus the two panel RPCs that read and save them.
 *
 * Extracted from index.js; behaviour is unchanged.
 */
import { createHash } from 'node:crypto'
import { basename } from 'node:path'
import { realpathSync } from 'node:fs'
import {
  AUTO_ASSIGN_AUTO,
  AUTO_ASSIGN_NONE,
  SETTINGS_FIELDS,
  keepUnlistedSettings,
  normalizeSettings,
  panelFields,
  projectFields,
  settingsFilePath,
  writeProjectSettings,
} from '../storage/settings.js'

/**
 * @param {object} deps
 * @param {object} deps.agentRuntime host agent port (presets).
 * @param {object} deps.runtime plugin runtime.
 * @param {object} deps.config live plugin config (mutated by `applyGlobalSettings`).
 * @param {(message: string) => void} deps.trace debug trace sink.
 * @param {() => void} deps.schedulePump re-queue the pump after a save.
 * @param {() => Promise<void>} deps.pumpNow drain the pump (heartbeat).
 * @param {() => void} deps.refreshProjects re-read project snapshots.
 * @param {() => void} deps.refreshProjectSettings re-read every project's settings.
 * @param {(key: string) => object} deps.settingsWorkspace resolve a workspace key for the settings tab.
 * @param {(path: string) => boolean} deps.projectDirectoryExists whether `<path>/.baton` exists.
 * @param {(project: object) => object} deps.prepareProjectWrite take project ownership for a write.
 * @param {() => Array<object>} deps.listRoles every role.
 * @param {() => {items: Array<object>}} deps.workspaceOptions every selectable workspace.
 */
export function createSettingsApi({ agentRuntime, runtime, config, trace, schedulePump, pumpNow, refreshProjects, refreshProjectSettings, settingsWorkspace, projectDirectoryExists, prepareProjectWrite, listRoles, workspaceOptions }) {
/** Meta key holding the global settings layer (per-record keys allow no colon). */
const GLOBAL_SETTINGS_KEY = 'settingsGlobal'
// Profile/default values before any stored global settings are folded in.
// Clearing a stored field must restore these, not leave the last live value.
const baseSettings = Object.fromEntries(SETTINGS_FIELDS.map(field => [field.key, config[field.key]]))

/** Let the MR watcher run soon after a save (optional; never breaks the save). */
function kickMrWatch() {
  try { runtime.mrWatch?.kick?.() } catch (error) { trace(`mr-watch kick failed: ${error?.message ?? error}`) }
}

/** `autoAssignRole` as the panel edits it: auto, none, or one role id. */
function autoAssignValue() {
  if (config.autoAssignRole === null) return AUTO_ASSIGN_NONE
  if (typeof config.autoAssignRole === 'string' && config.autoAssignRole !== '') return config.autoAssignRole
  return AUTO_ASSIGN_AUTO
}

/** Effective global settings, including knobs a profile set in its config. */
function globalSettings() {
  const stored = runtime.store?.get('meta', GLOBAL_SETTINGS_KEY)?.value
  const effective = {}
  for (const field of SETTINGS_FIELDS) {
    if (field.key === 'autoAssignRole') { effective.autoAssignRole = autoAssignValue(); continue }
    if (config[field.key] !== undefined) effective[field.key] = config[field.key]
  }
  if (stored !== null && typeof stored === 'object' && !Array.isArray(stored)) {
    for (const [key, value] of Object.entries(normalizeSettings(stored))) {
      if (key in effective) effective[key] = value
    }
  }
  return effective
}

/** Restart the liveness heartbeat; 0 or a disposed plugin leaves it off. */
function restartSweep() {
  if (runtime.sweep !== undefined) { clearInterval(runtime.sweep); runtime.sweep = undefined }
  if (runtime.disposed === true || !(config.reliveSweepMs > 0)) return
  runtime.sweep = setInterval(() => {
    if (runtime.disposed === true) return
    void pumpNow().catch(error => trace(`sweep failed ${String(error?.message ?? error)}`))
  }, config.reliveSweepMs)
  runtime.sweep.unref?.()
}

/** Fold one settings layer into the live config and re-arm the heartbeat. */
function applyGlobalSettings(values) {
  const settings = normalizeSettings(values)
  const auto = settings.autoAssignRole
  config.autoAssignRole = auto === undefined ? baseSettings.autoAssignRole
    : auto === AUTO_ASSIGN_AUTO ? undefined
      : auto === AUTO_ASSIGN_NONE ? null : auto
  for (const field of SETTINGS_FIELDS) {
    if (field.key === 'autoAssignRole') continue
    config[field.key] = settings[field.key] !== undefined ? settings[field.key] : baseSettings[field.key]
  }
  restartSweep()
}

/** Preset roster for the settings select; the port returns null when unavailable. */
async function presetOptions() {
  const presets = await agentRuntime.presets()
  if (!Array.isArray(presets)) return []
  return presets.map(preset => ({
    id: preset.id,
    name: preset.name ?? preset.id,
    description: preset.description ?? '',
    broken: preset.broken ?? null,
  }))
}

  const methods = {
    /**
     * Settings tab payload: the global layer, one project's overrides, and the
     * directories the panel may edit. An empty `workspace` shows globals only.
     */
    async settings({ workspace } = {}) {
      refreshProjectSettings()
      const options = workspaceOptions().items
      const project = typeof workspace === 'string' && workspace !== ''
        ? (() => {
          const selected = settingsWorkspace(workspace)
          const root = realpathSync(selected.path)
          const current = runtime.projects.get(root)
          const read = current?.files && !current.error
            ? current.settings
            : current && !current.error && !projectDirectoryExists(root)
              ? { values: {}, exists: false, revision: 'missing' }
              : { values: {}, exists: true, error: current?.error ?? 'project unavailable' }
          return {
            key: selected.id ?? selected.path,
            id: selected.id,
            title: selected.title,
            path: selected.path,
            file: settingsFilePath(selected.path),
            values: read.values,
            exists: read.exists,
            revision: JSON.stringify({ project: read.revision, global: createHash('sha256').update(JSON.stringify(globalSettings())).digest('hex') }),
            error: read.error ?? null,
          }
        })()
        : null
      return {
        global: globalSettings(),
        project,
        workspaces: options.map(item => ({
          id: item.id ?? null,
          title: item.title ?? basename(item.path ?? ''),
          path: item.path ?? null,
          count: item.count ?? 0,
        })),
        // Disabled bots are not offered as reviewers / auto-assign targets.
        roles: listRoles().filter(role => role.disabled !== true).map(role => ({ id: role.id, name: role.name, avatar: role.avatar ?? '' })),
        presets: await presetOptions(),
        fields: panelFields().map(field => ({ key: field.key, scope: field.scope, kind: field.kind, min: field.min ?? null, max: field.max ?? null, options: field.options ? [...field.options] : null })),
      }
    },
    /**
     * Save one settings layer. The global layer goes to the store; a project
     * layer goes to `<workspace>/.agents/baton-loop.json`, storing only the keys
     * that differ from the global layer so "inherit" stays the default.
     */
    async saveSettings({ scope, workspace, values, revision } = {}) {
      const parsed = typeof values === 'string' ? JSON.parse(values) : values
      let incoming = normalizeSettings(parsed)
      if (scope === 'global') {
        incoming = keepUnlistedSettings(incoming, parsed, normalizeSettings(runtime.store.get('meta', GLOBAL_SETTINGS_KEY)?.value))
        runtime.store.put('meta', GLOBAL_SETTINGS_KEY, { value: incoming })
        if (!await runtime.store.flush()) {
          throw new Error(`cannot save settings: ${runtime.store.lastWriteError?.message ?? 'storage error'}`)
        }
        applyGlobalSettings(incoming)
        refreshProjectSettings()
        schedulePump()
        kickMrWatch()
        return { scope: 'global', global: globalSettings(), project: null }
      }
      if (scope !== 'project') throw new Error(`unknown settings scope: ${scope ?? ''}`)
      const selected = settingsWorkspace(workspace)
      refreshProjects()
      const root = realpathSync(selected.path)
      const global = globalSettings()
      incoming = keepUnlistedSettings(incoming, parsed, runtime.projects.get(root)?.settings?.values)
      const allowed = new Set(projectFields())
      const overrides = {}
      for (const [key, value] of Object.entries(incoming)) {
        if (!allowed.has(key) || value === undefined) continue
        if (global[key] === value) continue
        overrides[key] = value
      }
      if (typeof revision !== 'string' || revision === '') throw new Error('project settings revision is required; reload settings')
      let baseline
      try { baseline = JSON.parse(revision) } catch { throw new Error('invalid project settings revision; reload settings') }
      const globalRevision = createHash('sha256').update(JSON.stringify(global)).digest('hex')
      if (typeof baseline?.project !== 'string' || baseline.global !== globalRevision) throw new Error('settings changed; reload settings')
      const project = prepareProjectWrite(runtime.projects.get(root))
      project.files.verifyProjectOwner()
      if (project.settings.revision !== baseline.project) throw new Error('settings changed; reload settings')
      const written = writeProjectSettings(selected.path, overrides, baseline.project)
      refreshProjectSettings()
      schedulePump()
      kickMrWatch()
      return {
        scope: 'project',
        global,
        project: {
          key: selected.id ?? selected.path,
          id: selected.id,
          title: selected.title,
          path: selected.path,
          file: written.path,
          values: written.values,
          exists: true,
          revision: JSON.stringify({ project: written.revision, global: globalRevision }),
          error: null,
          backup: written.backup ?? null,
        },
      }
    },
  }

  return { GLOBAL_SETTINGS_KEY, autoAssignValue, globalSettings, restartSweep, applyGlobalSettings, ...methods }
}
