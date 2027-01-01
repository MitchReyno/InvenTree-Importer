const { readFile } = require('node:fs/promises')
const { join, resolve } = require('node:path')
const { pathToFileURL } = require('node:url')
const {
  resolveDevelopmentSettings,
  targetEnvironment,
  withTargetSettingNames,
} = require('./settings.cjs')

const repository = resolve(__dirname, '../..')

function load(name) {
  return import(pathToFileURL(join(repository, 'intake-server/src/dev', name)).href)
}

/** A live app and one that only reads never share a directory, even one that is named outright. */
async function requireSameKind(root, target) {
  let state
  try {
    state = JSON.parse(await readFile(join(root, 'app.json'), 'utf8'))
  } catch {
    // Nothing is prepared there yet, or its own reader refuses it with a reason.
    return
  }
  if (Boolean(state?.target?.live) !== Boolean(target.live)) {
    throw new Error('development_target_binding_changed')
  }
}

/** The server `pnpm dev` would read with these settings, and the settings as setup takes them. */
async function developmentTargetFor(settings) {
  const [targetModule, identity] = await Promise.all(['target.ts', 'pg-identity.ts'].map(load))
  const { targetSettings } = resolveDevelopmentSettings(settings, {
    stateDirectory: identity.stateDirectory(settings),
    repository,
  })
  const values = targetEnvironment(settings, targetSettings)
  const target = withTargetSettingNames(() => targetModule.developmentTarget(values), settings)
  return { target, values }
}

/**
 * The app directory `pnpm dev` retains for these settings, including an explicit
 * INTAKE_APP_STATE, for the commands that work on it without starting the app.
 */
async function appStateRoot(settings) {
  const [targetModule, identity, localInventree] = await Promise.all(
    ['target.ts', 'pg-identity.ts', 'local-inventree.ts'].map(load),
  )
  const { target, values } = await developmentTargetFor(settings)
  // The same credential check as `pnpm dev`, so nothing goes to a namespace dev refuses.
  withTargetSettingNames(() => targetModule.developmentCredential(values, target), settings)
  const scope = { serverId: '' }
  if (!values.INTAKE_APP_STATE) {
    scope.serverId = await identity.serverIdentity(values)
    if (target.kind === 'local-inventree') {
      scope.instanceId = (await localInventree.readLocalInventree(values)).instanceId
    }
  }
  const root = targetModule.developmentStateRoot(values, target, scope)
  await requireSameKind(root, target)
  return root
}

module.exports = { appStateRoot, developmentTargetFor }
