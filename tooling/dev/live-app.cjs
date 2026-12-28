/**
 * The live app's part of `pnpm dev`: the source it may run, the designation it needs, and the
 * runner's private configuration, which goes when the app stops. Every other start gets `null`.
 */
const { parseArgs } = require('node:util')
const { DevelopmentSettingsError } = require('./settings.cjs')
const { requireMainSource, requireSameSource, watchLiveSource } = require('./live-source.cjs')

const DESIGNATE_USAGE =
  'pnpm dev:designate --confirm-origin=<the address of the InvenTree> --label=<a name for it>'

/**
 * What `pnpm dev:designate` was asked, or null for any other start. The address is retyped, so it
 * is compared with the settings before anything is touched.
 */
function designationRequest(argv, target) {
  if (!argv.includes('--designate')) {
    return null
  }
  let values
  try {
    values = parseArgs({
      args: argv,
      options: {
        designate: { type: 'boolean' },
        'confirm-origin': { type: 'string' },
        label: { type: 'string' },
      },
      strict: true,
    }).values
  } catch {
    values = {}
  }
  const confirmOrigin = values['confirm-origin']
  const label = values.label
  if (!confirmOrigin || !label) {
    throw refusal('explicit_designation_arguments_required', [DESIGNATE_USAGE])
  }
  if (target.kind !== 'read-only' || !target.live) {
    throw new DevelopmentSettingsError('live_settings_required', [
      {
        name: 'INTAKE_INVENTREE_READ_ONLY',
        hint: 'set false, with the other live settings, to designate an external InvenTree',
      },
    ])
  }
  if (confirmOrigin !== target.origin) {
    throw refusal('designation_not_confirmed', [
      '--confirm-origin must be exactly the address in INTAKE_INVENTREE_URL.',
    ])
  }
  return { confirmOrigin, label }
}

function refusal(code, details) {
  return Object.assign(new Error(code), { details })
}

/** The lines a refusal prints: its code, then what explains it. */
function refusalLines(error, code) {
  return Array.isArray(error?.details) ? [code, ...error.details] : [code]
}

/**
 * Checks the source of a live app and returns what the launcher asks of it afterwards. It is
 * called before any service or state is touched.
 */
async function openLiveApp({ target, designation, repository, env, writerFiles, source = {} }) {
  if (target.kind !== 'read-only' || !target.live) {
    return null
  }
  const check = { requireMainSource, requireSameSource, watchLiveSource, ...source }
  const { digest, commit } = await check.requireMainSource(repository, env)
  let ownedRoot
  let closeWatch = () => {}
  return {
    commit,
    /** Once the app's lock is held: refuses a wrong or undesignated state, then takes it over. */
    async claim(root) {
      const { requireDesignatedApp, requireUndesignatedApp } = writerFiles
      await (designation ? requireUndesignatedApp(root) : requireDesignatedApp(root))
      ownedRoot = root
    },
    /** Setup may migrate and the runner writes, so each starts only on the checked source. */
    requireSameSource: () => check.requireSameSource(repository, digest, env),
    /** Watches from here to the end of the run, so a change during startup stops it too. */
    async watch(changed) {
      closeWatch = await check.watchLiveSource(repository, digest, changed, { env })
    },
    closeWatch: () => closeWatch(),
    /** After every process has stopped and before the lock is released. */
    async removeRunnerConfig() {
      if (ownedRoot) {
        await writerFiles.removeLocalRunnerConfig(ownedRoot)
      }
    },
  }
}

module.exports = { designationRequest, openLiveApp, refusalLines }
