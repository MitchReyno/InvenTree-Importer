const { join } = require('node:path')
const { agentWorkerSettings } = require('./settings.cjs')

/**
 * Orders what must exist before the supervisor picks a state root: the database
 * server (and, for local-inventree, the whole local stack), then the identity
 * the root is scoped to.
 */
async function prepareDevelopment(settings, target, deps) {
  if (target.kind === 'local-inventree') {
    // `inventree:dev up` starts the shared database itself, then InvenTree.
    await deps.startLocalInventree()
  } else if (!settings.INTAKE_DEV_ADMIN_URL) {
    await deps.startServices()
  }
  const serverId = await deps.serverIdentity(settings)
  const local =
    target.kind === 'local-inventree' ? await deps.readLocalInventree(settings) : undefined
  const scope = local ? { serverId, instanceId: local.instanceId } : { serverId }
  return { serverId, scope, key: local?.readToken, root: deps.stateRoot(settings, target, scope) }
}

/**
 * The read target the API child is given; only fake (v1) state carries its own runner profile.
 * Without a deployment ID the API cannot authorize an effect, which keeps a read-only mock read-only.
 */
function apiTargetEnv(target, state, key, { readOnly } = {}) {
  // Required: a dropped flag must fail rather than quietly grant the mock its deployment.
  if (typeof readOnly !== 'boolean') {
    throw new Error('read_only_decision_required')
  }
  if (state.version === 1) {
    // The fake's reader token; the API never gets its writer token, which only the runner uses.
    return {
      INTAKE_CREDENTIAL_REF: 'owned_development',
      INTAKE_DEV_API_KEY: state.readKey,
      INTAKE_READ_ORIGIN: state.runnerConfig.profile.origin,
      ...(readOnly ? {} : { INTAKE_DEPLOYMENT_ID: state.runnerConfig.deploymentId }),
    }
  }
  // A designated server's deployment lets the API say where approvals write and approve.
  const deployment = state.writer && !readOnly
  return {
    INTAKE_CREDENTIAL_REF: target.credentialRef,
    INTAKE_DEV_API_KEY: key,
    INTAKE_READ_ORIGIN: target.origin,
    ...(deployment ? { INTAKE_DEPLOYMENT_ID: state.writer.deploymentId } : {}),
  }
}

/**
 * The agent worker's whole environment: provider and VM settings, the origins its VM egress
 * protects, its profile, state root and databases. The protected origins come straight from
 * the launcher's own values: the app's public origin, its tailnet identity when it has one,
 * and the inventory origin in the target environment. Its own app origin is not passed.
 */
function agentChildEnvironment({
  resolved,
  settings,
  profile,
  root,
  state,
  writerUrl,
  publicOrigin,
  tailnet,
  targetEnv,
  decoderImage,
}) {
  const origins = {
    appOrigin: publicOrigin,
    tailnetOrigin: tailnet ? tailnet.origin : undefined,
    inventoryOrigin: targetEnv.INTAKE_READ_ORIGIN,
  }
  return {
    ...agentWorkerSettings(resolved, settings, origins),
    INTAKE_PROCESSING_PROFILE: profile,
    INTAKE_SYNTHETIC_ROUTE: resolved.syntheticRoute,
    INTAKE_AGENT_STATE_ROOT: join(root, 'agents'),
    INTAKE_AGENT_DATABASE_URL: state.processingUrl,
    INTAKE_AGENT_SCHEDULER_DATABASE_URL:
      state.version === 1 ? state.runnerConfig.schedulerDatabaseUrl : state.schedulerUrl,
    ...(writerUrl ? { INTAKE_AGENT_WRITER_DATABASE_URL: writerUrl } : {}),
    // The image tools take their decoder slots from the host's shared local owner.
    ...(decoderImage
      ? { INTAKE_MEDIA_DECODER_IMAGE: decoderImage, INTAKE_MEDIA_LOCAL_DECODER_OWNER: 'shared' }
      : {}),
  }
}

/**
 * What setup is told besides the target. Only a start that writes, or a designation, gets what
 * leads to the writer token; a check of held agent slots writes nothing.
 */
function setupWriterEnvironment({
  target,
  resolved,
  publicOrigin,
  readKey,
  designation,
  reapAgents,
}) {
  const live = target.kind === 'read-only' && target.live === true
  const tokenFile = live
    ? { INTAKE_INVENTREE_WRITER_TOKEN_FILE: resolved.live.writerTokenFile }
    : {}
  if (designation) {
    return {
      ...tokenFile,
      INTAKE_DEV_API_KEY: readKey,
      INTAKE_DESIGNATE_ORIGIN: designation.confirmOrigin,
      INTAKE_DESIGNATE_LABEL: designation.label,
    }
  }
  const writes = (live || target.kind === 'local-inventree') && !resolved.readOnly && !reapAgents
  return writes ? { ...tokenFile, INTAKE_INVENTREE_WRITABLE: '1', INTAKE_ORIGIN: publicOrigin } : {}
}

/** Sign-in settings for the API child. The addresses are the launcher's own, never the operator's. */
function signInEnvironment(access, inventoryOrigin, tailnet) {
  if (access.mode === 'development-key') {
    return {}
  }
  return {
    INTAKE_ACCESS_MODE: access.mode,
    // Sign-in must use the server the app reads, so its usual address is the default.
    INTAKE_SIGN_IN_ISSUER: access.issuer ?? `${inventoryOrigin}/o`,
    ...(access.clientId ? { INTAKE_SIGN_IN_CLIENT_ID: access.clientId } : {}),
    ...(access.ownerUserId ? { INTAKE_OWNER_USER_ID: access.ownerUserId } : {}),
    ...(tailnet ? { INTAKE_PUBLIC_ORIGINS: tailnet.origin } : {}),
  }
}

/** The API child's settings, as `pnpm dev` starts it. */
function apiChildEnvironment({
  resolved,
  publicOrigin,
  apiPort,
  state,
  targetEnv,
  targetKind,
  secretsDir,
  tailnet,
}) {
  return {
    INTAKE_ORIGIN: publicOrigin,
    INTAKE_DEV_LISTEN_PORT: String(apiPort),
    INTAKE_DATABASE_URL: state.apiUrl,
    ...targetEnv,
    INTAKE_PROCESSING_PROFILE: resolved.profile,
    INTAKE_SYNTHETIC_ROUTE: resolved.syntheticRoute,
    // Lets the connection status name the owned test target.
    INTAKE_TARGET_PROFILE: targetKind,
    INTAKE_SECRETS_DIR: secretsDir,
    ...signInEnvironment(resolved.access, targetEnv.INTAKE_READ_ORIGIN, tailnet),
  }
}

/**
 * A writable mock runs the owned apply runner. The local stack and a live app run a designated one
 * once their state has a `writer`, which setup accepts for no other target.
 */
function startsApplyRunner(state, readOnly) {
  if (typeof readOnly !== 'boolean') {
    throw new Error('read_only_decision_required')
  }
  return (state.version === 1 || Boolean(state.writer)) && !readOnly
}

/** The runner's private configuration: the mock's from its fixture, any other's from setup. */
function applyRunnerConfigPath(state) {
  return state.version === 1 ? state.runnerConfigPath : state.writer.runnerConfigPath
}

/** Children share the supervisor's resolved state directory and never re-read an env file. */
function serviceEnvironment(baseEnv, settings, stateDirectory) {
  return {
    ...baseEnv,
    INTAKE_DEV_STATE: stateDirectory(settings),
    INTAKE_ENV_FILE: '',
    ...(settings.INTAKE_LOG_LEVEL === undefined
      ? {}
      : { INTAKE_LOG_LEVEL: settings.INTAKE_LOG_LEVEL }),
  }
}

/** Under the supervisor lock, the local instance must still be the one the root was chosen for. */
async function confirmLocalInventree(settings, target, prepared, readLocalInventree) {
  if (target.kind !== 'local-inventree') return
  const current = await readLocalInventree(settings)
  if (current.instanceId !== prepared.scope.instanceId || current.readToken !== prepared.key) {
    throw new Error('local_inventree_changed_during_startup')
  }
}

/**
 * Whether this run talks to a Docker engine. The reap check with an external database does not:
 * it starts no media worker and no shared server. Every other run does, including one that
 * already has a decoder image, because the media worker still launches that image.
 */
function developmentNeedsDocker(settings, target, options) {
  if (target.kind === 'local-inventree') {
    return true
  }
  if (options.managedVm) {
    return true
  }
  if (!settings.INTAKE_DEV_ADMIN_URL) {
    return true
  }
  return !options.reapAgents
}

/**
 * The supervisor's startup order: services with the shared child env, the scoped state root,
 * its lock, then a re-check that the local instance did not change before the lock was held.
 */
async function startSupervision(settings, target, deps) {
  const serviceEnv = serviceEnvironment(deps.baseEnv, settings, deps.stateDirectory)
  const prepared = await prepareDevelopment(settings, target, {
    startServices: () => deps.startServices(serviceEnv),
    startLocalInventree: () => deps.startLocalInventree(serviceEnv),
    serverIdentity: deps.serverIdentity,
    readLocalInventree: deps.readLocalInventree,
    stateRoot: deps.stateRoot,
  })
  const release = await deps.privateState(prepared.root)
  try {
    await confirmLocalInventree(settings, target, prepared, deps.readLocalInventree)
  } catch (error) {
    await release()
    throw error
  }
  return { serviceEnv, prepared, release }
}

/**
 * A supervised child's environment. The replacement read token's directory is left out of the
 * shared part; only the API child names it, in its own settings.
 */
function supervisedEnv(shared, scope, extra) {
  const { INTAKE_SECRETS_DIR: _secretsDir, ...rest } = shared
  return { ...rest, ...scope, ...extra }
}

/** The recover-only check's environment (`pnpm agents:reap`): the worker's, in its check mode. */
function recoverOnlyEnv(shared, scope, agentEnv) {
  return { ...supervisedEnv(shared, scope, agentEnv), INTAKE_AGENT_RECOVER_ONLY: '1' }
}

module.exports = {
  agentChildEnvironment,
  recoverOnlyEnv,
  apiChildEnvironment,
  supervisedEnv,
  prepareDevelopment,
  apiTargetEnv,
  setupWriterEnvironment,
  startsApplyRunner,
  applyRunnerConfigPath,
  serviceEnvironment,
  developmentNeedsDocker,
  confirmLocalInventree,
  startSupervision,
}
