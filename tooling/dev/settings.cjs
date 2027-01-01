/**
 * Turns the `pnpm dev` switches into the internal target settings and processing profile its
 * children understand. Pure: no files, network or processes.
 */

const { join, isAbsolute, resolve, sep } = require('node:path')

class DevelopmentSettingsError extends Error {
  /** @param {string} code @param {{ name: string, replacement?: string, hint?: string }[]} names */
  constructor(code, names = []) {
    super(code)
    this.names = names
  }
}

/**
 * Retired user-facing names, each with its replacement or, when nothing replaces it, a hint. Only
 * their names are ever reported, never their values.
 */
const RETIRED_SETTINGS = [
  {
    name: 'INTAKE_TARGET_PROFILE',
    replacement: 'INTAKE_USE_MOCK_INVENTREE, INTAKE_USE_LOCAL_INVENTREE, INTAKE_INVENTREE_URL',
  },
  {
    name: 'INTAKE_PROCESSING_PROFILE',
    replacement: 'INTAKE_USE_MOCK_AI_AGENTS, INTAKE_RUN_AGENTS_IN_VM',
  },
  {
    name: 'INTAKE_READ_ORIGIN',
    replacement: 'INTAKE_INVENTREE_URL (keep INTAKE_CREDENTIAL_REF to reuse its data)',
  },
  { name: 'INTAKE_DEV_API_KEY', replacement: 'INTAKE_INVENTREE_TOKEN' },
  // Provider sign-in goes through the intake API, so there is no credential proxy to turn on.
  { name: 'INTAKE_PERSONAL_MANAGEMENT', hint: 'unused; remove it' },
  // Every profile runs agent sessions.
  { name: 'INTAKE_USE_AGENT_SESSIONS', hint: 'unused; remove it' },
  // Every VM turn has a tool worker.
  { name: 'INTAKE_VM_AGENT_TOOLS', hint: 'unused; remove it' },
  // No start drains a profile.
  { name: 'INTAKE_VM_AGENT_DRAIN', hint: 'unused; remove it' },
  // It kept everyone else out, so it is refused rather than ignored.
  {
    name: 'INTAKE_OWNER_USER_ID',
    hint: 'remove it; anyone with the needed InvenTree permissions can sign in',
  },
]

/** The credential-reference length limit `developmentTarget` and the API enforce. */
const MAX_CREDENTIAL_REF_LENGTH = 128

function present(settings, name) {
  const value = settings[name]
  return value !== undefined && value !== ''
}

/** True, false, or undefined when unset; any other value is refused by name. */
function switchValue(settings, name) {
  if (!present(settings, name)) {
    return undefined
  }
  const value = settings[name].toLowerCase()
  if (value === 'true' || value === '1') {
    return true
  }
  if (value === 'false' || value === '0') {
    return false
  }
  throw new DevelopmentSettingsError('invalid_development_setting', [{ name }])
}

function refuseRetiredSettings(settings) {
  const found = RETIRED_SETTINGS.filter(({ name }) => present(settings, name))
  // Copies, so a caller changing the error's names cannot change the table.
  const retired = found.map((entry) => ({ ...entry }))
  if (retired.length > 0) {
    throw new DevelopmentSettingsError('retired_development_setting', retired)
  }
}

/** A stable namespace reference for an external server, from its host. */
function derivedCredentialRef(address) {
  let host
  try {
    host = new URL(address).hostname
  } catch {
    // The target policy refuses the origin itself with its own code.
    return 'inventree'
  }
  const safeHost = host.replace(/[^a-zA-Z0-9_-]/g, '_')
  return `inventree_${safeHost}`.slice(0, MAX_CREDENTIAL_REF_LENGTH)
}

function externalTarget(settings) {
  const address = settings.INTAKE_INVENTREE_URL
  const credentialRef = present(settings, 'INTAKE_CREDENTIAL_REF')
    ? settings.INTAKE_CREDENTIAL_REF
    : derivedCredentialRef(address)
  return {
    INTAKE_TARGET_PROFILE: 'read-only',
    INTAKE_READ_ORIGIN: address,
    INTAKE_CREDENTIAL_REF: credentialRef,
    ...(present(settings, 'INTAKE_INVENTREE_TOKEN')
      ? { INTAKE_DEV_API_KEY: settings.INTAKE_INVENTREE_TOKEN }
      : {}),
  }
}

/** Settings that only mean something for an external server, besides its address. */
const EXTERNAL_SETTINGS = [
  'INTAKE_INVENTREE_TOKEN',
  'INTAKE_CREDENTIAL_REF',
  'INTAKE_INVENTREE_WRITE_ORIGIN',
  'INTAKE_INVENTREE_WRITER_TOKEN_FILE',
]

/** Real-server settings an explicit mock overrides, in the order they are reported. */
function overriddenByMock(settings) {
  const ignored = []
  if (switchValue(settings, 'INTAKE_USE_LOCAL_INVENTREE') === true) {
    ignored.push('INTAKE_USE_LOCAL_INVENTREE')
  }
  for (const name of ['INTAKE_INVENTREE_URL', ...EXTERNAL_SETTINGS]) {
    if (present(settings, name)) {
      ignored.push(name)
    }
  }
  return ignored
}

function resolveInventory(settings) {
  const mock = switchValue(settings, 'INTAKE_USE_MOCK_INVENTREE')
  const local = switchValue(settings, 'INTAKE_USE_LOCAL_INVENTREE') === true
  const external = present(settings, 'INTAKE_INVENTREE_URL')
  const externalSettings = EXTERNAL_SETTINGS.filter((name) => present(settings, name))

  if (mock === true) {
    return {
      targetSettings: { INTAKE_TARGET_PROFILE: 'fake' },
      ignored: overriddenByMock(settings),
    }
  }

  // The local stack owns its origin, key and database server; nothing may redirect them.
  const localConflicts = [
    ...(external ? ['INTAKE_INVENTREE_URL'] : []),
    ...externalSettings,
    ...(present(settings, 'INTAKE_DEV_ADMIN_URL') ? ['INTAKE_DEV_ADMIN_URL'] : []),
  ]
  if (local && localConflicts.length > 0) {
    throw new DevelopmentSettingsError(
      'conflicting_development_target_settings',
      localConflicts.map((name) => ({ name })),
    )
  }

  if (!external && externalSettings.length > 0) {
    throw new DevelopmentSettingsError(
      'conflicting_development_target_settings',
      externalSettings.map((name) => ({ name })),
    )
  }

  if (local) {
    return { targetSettings: { INTAKE_TARGET_PROFILE: 'local-inventree' }, ignored: [] }
  }
  if (external) {
    return { targetSettings: externalTarget(settings), ignored: [] }
  }
  if (mock === false) {
    throw new DevelopmentSettingsError('inventree_server_required')
  }
  return { targetSettings: { INTAKE_TARGET_PROFILE: 'fake' }, ignored: [] }
}

/** Writes default to off for every server but the mock. */
function resolveReadOnly(settings, targetKind) {
  return switchValue(settings, 'INTAKE_INVENTREE_READ_ONLY') ?? targetKind !== 'fake'
}

/** Whether a path is the repository or in it, however it is written. */
function insideRepository(path, repository) {
  const resolved = resolve(path)
  return resolved === repository || resolved.startsWith(repository + sep)
}

/**
 * What a live app needs: `pnpm dev` writing to a designated external server. Naming the server a
 * second time keeps a changed address from turning on writes to it. Every missing or wrong setting
 * is refused together, by name.
 */
function resolveLive(settings, { access, mockAgents, repository }) {
  const address = settings.INTAKE_INVENTREE_URL
  const tokenFile = settings.INTAKE_INVENTREE_WRITER_TOKEN_FILE
  const wrong = []
  // One spelling, so the address typed to designate the server is the one compared here.
  if (!/^https:/.test(address) || !URL.canParse(address) || new URL(address).origin !== address) {
    wrong.push({
      name: 'INTAKE_INVENTREE_URL',
      hint: 'writing needs an HTTPS address in lower case, with nothing after the host and port',
    })
  }
  if (settings.INTAKE_INVENTREE_WRITE_ORIGIN !== address) {
    wrong.push({
      name: 'INTAKE_INVENTREE_WRITE_ORIGIN',
      hint: 'must be exactly the same as INTAKE_INVENTREE_URL',
    })
  }
  if (!tokenFile || !isAbsolute(tokenFile) || insideRepository(tokenFile, repository)) {
    wrong.push({
      name: 'INTAKE_INVENTREE_WRITER_TOKEN_FILE',
      hint: "the absolute path of a private file outside the repository, holding only the writer's token",
    })
  }
  if (access.mode !== 'inventree-login') {
    wrong.push({ name: 'INTAKE_ACCESS_MODE', hint: 'use inventree-login' })
  }
  if (mockAgents) {
    wrong.push({ name: 'INTAKE_USE_MOCK_AI_AGENTS', hint: 'set false for real agents' })
  }
  if (wrong.length > 0) {
    throw new DevelopmentSettingsError('inventree_writes_need_designation', [
      ...wrong,
      {
        name: 'INTAKE_INVENTREE_READ_ONLY',
        hint: 'unset it to only read the server; to write, fix the settings above and designate the server once with `pnpm dev:designate`',
      },
    ])
  }
  return { writerTokenFile: tokenFile }
}

function resolveProcessing(settings) {
  const mockAgents = switchValue(settings, 'INTAKE_USE_MOCK_AI_AGENTS') ?? true
  const agentsInVm = switchValue(settings, 'INTAKE_RUN_AGENTS_IN_VM') ?? false

  if (mockAgents && agentsInVm) {
    throw new DevelopmentSettingsError('scripted_vm_agents_unsupported', [
      {
        name: 'INTAKE_USE_MOCK_AI_AGENTS',
        hint: 'scripted agents run only on the host; set false for real agents in the VM',
      },
      { name: 'INTAKE_RUN_AGENTS_IN_VM', hint: 'or leave unset to run them on the host' },
    ])
  }
  if (mockAgents) {
    return { profile: 'synthetic-session/1', mockAgents, agentsInVm }
  }
  return {
    profile: agentsInVm ? 'shared-vm-agent/4' : 'native-agent/3',
    mockAgents,
    agentsInVm,
  }
}

/** The forms `tooling/deployment/bridge/relay.mjs` accepts, so the launcher never starts a relay it refuses. */
const VM_LAUNCH_FORMS = {
  INTAKE_VM_NAME: /^[a-z0-9][a-z0-9-]*$/,
  INTAKE_VM_GUEST_DIR: /^\/[a-zA-Z0-9_./-]+$/,
  INTAKE_VM_RUNNER_IMAGE: /^[a-zA-Z0-9][a-zA-Z0-9._/:@-]+$/,
}

/** The port range `relay.mjs` accepts. */
function validRelayPort(value) {
  return /^[0-9]+$/.test(value) && Number(value) >= 1 && Number(value) <= 65535
}

/** Defaults matching the README's VM walkthrough, so a fresh clone needs only the two switches. */
const VM_DEFAULTS = {
  INTAKE_VM_PORT: '14313',
  INTAKE_VM_NAME: 'bench-agent',
  INTAKE_VM_RUNNER_IMAGE: 'bench-intake-runner:personal',
}
/** The pairing directory's name inside the development state directory. */
const VM_PAIR_DIRECTORY = 'vm-pair'
/** Shown for a guest directory that is looked up inside the guest after boot. */
const GUEST_DIR_DEFAULT_LABEL = 'bench-intake-guest in the guest home'

/** The pairing directory and port the session worker uses whenever agents run in the VM. */
function resolveVmPairing(settings, stateDirectory, defaulted) {
  let pair = settings.INTAKE_VM_PAIR
  if (!present(settings, 'INTAKE_VM_PAIR')) {
    if (!stateDirectory) {
      // A programming error in the caller, not a setting the developer can fix.
      throw new Error('development_state_directory_required')
    }
    pair = join(stateDirectory, VM_PAIR_DIRECTORY)
    defaulted.push('INTAKE_VM_PAIR')
  }
  let port = settings.INTAKE_VM_PORT
  if (!present(settings, 'INTAKE_VM_PORT')) {
    port = VM_DEFAULTS.INTAKE_VM_PORT
    defaulted.push('INTAKE_VM_PORT')
  } else if (!validRelayPort(port)) {
    throw new DevelopmentSettingsError('invalid_vm_launch_setting', [{ name: 'INTAKE_VM_PORT' }])
  }
  return { pair, port }
}

/** Whether `pnpm dev` runs the VM side: on for real VM agents unless switched off. */
function resolveManaged(settings, agentsInVm) {
  const requested = switchValue(settings, 'INTAKE_VM_MANAGED')
  if (requested === true && !agentsInVm) {
    throw new DevelopmentSettingsError('vm_launch_requires_real_vm_agents', [
      { name: 'INTAKE_VM_MANAGED' },
      { name: 'INTAKE_RUN_AGENTS_IN_VM' },
      { name: 'INTAKE_USE_MOCK_AI_AGENTS' },
    ])
  }
  return requested ?? agentsInVm
}

function resolveEvidenceDelivery(settings) {
  const value = settings.INTAKE_VM_EVIDENCE_DELIVERY || 'file'
  if (value !== 'inline' && value !== 'file') {
    throw new DevelopmentSettingsError('invalid_development_setting', [
      { name: 'INTAKE_VM_EVIDENCE_DELIVERY', hint: 'use inline or file' },
    ])
  }
  return value
}

/** The VM `pnpm dev` boots and relays into; a null guest directory is looked up after boot. */
function resolveVmLaunch(settings, pairing, keepRunning, defaulted) {
  const value = (name) => {
    if (present(settings, name)) {
      return settings[name]
    }
    defaulted.push(name)
    return VM_DEFAULTS[name] ?? null
  }
  const name = value('INTAKE_VM_NAME')
  const guestDir = value('INTAKE_VM_GUEST_DIR')
  const image = value('INTAKE_VM_RUNNER_IMAGE')
  const malformed = Object.entries({
    INTAKE_VM_NAME: name,
    INTAKE_VM_GUEST_DIR: guestDir,
    INTAKE_VM_RUNNER_IMAGE: image,
  })
    .filter(([key, current]) => current !== null && !VM_LAUNCH_FORMS[key].test(current))
    .map(([key]) => ({ name: key }))
  if (malformed.length > 0) {
    throw new DevelopmentSettingsError('invalid_vm_launch_setting', malformed)
  }
  return {
    name,
    guestDir,
    image,
    pair: pairing.pair,
    port: pairing.port,
    evidenceDelivery: resolveEvidenceDelivery(settings),
    keepRunning,
  }
}

/**
 * Resolves every `pnpm dev` switch before any setup. `targetSettings` uses the internal names
 * `developmentTarget` and the child processes read.
 */
/**
 * Where a replacement read token is saved: the operator's absolute directory, or null for the
 * default `secrets/` under the prepared state root, which only the launcher knows.
 */
function resolveSecretsDir(settings) {
  if (!present(settings, 'INTAKE_SECRETS_DIR')) {
    return null
  }
  if (!isAbsolute(settings.INTAKE_SECRETS_DIR)) {
    throw new DevelopmentSettingsError('invalid_development_setting', [
      { name: 'INTAKE_SECRETS_DIR' },
    ])
  }
  return settings.INTAKE_SECRETS_DIR
}

/** HTTPS, or an address on this computer, as the API requires of the server users sign in to. */
function isPrivateAddress(address) {
  const { protocol, hostname } = new URL(address)
  return protocol === 'https:' || ['127.0.0.1', 'localhost', '[::1]'].includes(hostname)
}

/**
 * How browsers get access. The API checks the values; here only what the launcher alone can tell
 * is refused, so a requested sign-in mode never starts as anything else.
 */
function resolveAccess(settings, targetKind) {
  const mode = settings.INTAKE_ACCESS_MODE || 'development-key'
  if (mode === 'development-key') {
    return { mode }
  }
  if (mode !== 'inventree-login') {
    throw new DevelopmentSettingsError('invalid_development_setting', [
      { name: 'INTAKE_ACCESS_MODE', hint: 'use development-key or inventree-login' },
    ])
  }
  if (targetKind === 'fake') {
    throw new DevelopmentSettingsError('sign_in_requires_inventree', [
      {
        name: 'INTAKE_ACCESS_MODE',
        hint: 'the mock inventory has no sign-in; use the local or an external InvenTree',
      },
    ])
  }
  const inventory = settings.INTAKE_INVENTREE_URL
  if (targetKind === 'read-only' && URL.canParse(inventory) && !isPrivateAddress(inventory)) {
    throw new DevelopmentSettingsError('invalid_development_setting', [
      { name: 'INTAKE_INVENTREE_URL', hint: 'signing in needs an HTTPS address' },
    ])
  }
  if (present(settings, 'INTAKE_PUBLIC_ORIGINS')) {
    throw new DevelopmentSettingsError('invalid_development_setting', [
      { name: 'INTAKE_PUBLIC_ORIGINS', hint: 'pnpm dev passes its own addresses; unset this' },
    ])
  }
  // The launcher fills in the local client, but never puts a secret in the operator's own directory.
  const localClient =
    targetKind === 'local-inventree' && !present(settings, 'INTAKE_SIGN_IN_CLIENT_ID')
  if (localClient && present(settings, 'INTAKE_SECRETS_DIR')) {
    throw new DevelopmentSettingsError('sign_in_client_required', [
      {
        name: 'INTAKE_SIGN_IN_CLIENT_ID',
        hint: 'set it, and put its secret in the secrets directory; or unset INTAKE_SECRETS_DIR',
      },
      { name: 'INTAKE_SECRETS_DIR' },
    ])
  }
  return {
    mode,
    localClient,
    issuer: settings.INTAKE_SIGN_IN_ISSUER || undefined,
    clientId: settings.INTAKE_SIGN_IN_CLIENT_ID || undefined,
  }
}

function resolveDevelopmentSettings(settings, { stateDirectory, repository } = {}) {
  refuseRetiredSettings(settings)
  const evidenceDelivery = resolveEvidenceDelivery(settings)
  const evidenceImage = settings.INTAKE_VM_EVIDENCE_IMAGE || 'preview'
  if (!['preview', 'original'].includes(evidenceImage)) {
    throw new DevelopmentSettingsError('invalid_development_setting', [
      { name: 'INTAKE_VM_EVIDENCE_IMAGE', hint: 'use preview or original' },
    ])
  }
  const { targetSettings, ignored } = resolveInventory(settings)
  const readOnly = resolveReadOnly(settings, targetSettings.INTAKE_TARGET_PROFILE)
  const access = resolveAccess(settings, targetSettings.INTAKE_TARGET_PROFILE)
  const { profile, mockAgents, agentsInVm } = resolveProcessing(settings)
  const writesExternally = targetSettings.INTAKE_TARGET_PROFILE === 'read-only' && !readOnly
  const live = writesExternally ? resolveLive(settings, { access, mockAgents, repository }) : null
  const syntheticRoute = 'local'
  if (settings.INTAKE_SYNTHETIC_ROUTE && settings.INTAKE_SYNTHETIC_ROUTE !== syntheticRoute) {
    throw new DevelopmentSettingsError('synthetic_route_mismatch', [
      { name: 'INTAKE_SYNTHETIC_ROUTE', hint: `use ${syntheticRoute}` },
    ])
  }
  // Checked whether or not the VM is managed, like the other switches.
  const keepRunning = switchValue(settings, 'INTAKE_VM_KEEP_RUNNING') ?? false
  const secretsDir = resolveSecretsDir(settings)
  const managed = resolveManaged(settings, agentsInVm)
  const defaulted = []
  const vmPairing = agentsInVm ? resolveVmPairing(settings, stateDirectory, defaulted) : null
  const vm = managed ? resolveVmLaunch(settings, vmPairing, keepRunning, defaulted) : null
  return {
    evidenceImage,
    evidenceDelivery,
    targetSettings: live ? { ...targetSettings, INTAKE_LIVE_APP: '1' } : targetSettings,
    readOnly,
    live,
    access,
    profile,
    syntheticRoute,
    mockAgents,
    agentsInVm,
    ignored,
    vmPairing,
    vm,
    defaulted,
    secretsDir,
  }
}

/**
 * The VM `pnpm vm:setup` prepares: the same names, defaults and checks as `pnpm dev`, whether or
 * not the agent switches are on yet, so setup can run before them.
 */
function resolveVmSetup(settings, { stateDirectory } = {}) {
  refuseRetiredSettings(settings)
  const defaulted = []
  const keepRunning = switchValue(settings, 'INTAKE_VM_KEEP_RUNNING') ?? false
  const pairing = resolveVmPairing(settings, stateDirectory, defaulted)
  return resolveVmLaunch(settings, pairing, keepRunning, defaulted)
}

/** User-facing and internal target names; only the resolved internal values may reach the policy. */
const TARGET_SETTING_NAMES = [
  'INTAKE_TARGET_PROFILE',
  'INTAKE_LIVE_APP',
  'INTAKE_READ_ORIGIN',
  'INTAKE_CREDENTIAL_REF',
  'INTAKE_DEV_API_KEY',
  'INTAKE_INVENTREE_URL',
  'INTAKE_INVENTREE_TOKEN',
  'INTAKE_INVENTREE_WRITE_ORIGIN',
  'INTAKE_INVENTREE_WRITER_TOKEN_FILE',
]

/** The settings `developmentTarget` and the state helpers read, with the resolved target in place. */
function targetEnvironment(settings, targetSettings) {
  // An empty admin URL means unset here too; the target policy would treat it as supplied.
  const others = Object.fromEntries(
    Object.entries(settings).filter(
      ([name, value]) =>
        !TARGET_SETTING_NAMES.includes(name) && !(name === 'INTAKE_DEV_ADMIN_URL' && value === ''),
    ),
  )
  return { ...others, ...targetSettings }
}

/** Settings the agent worker receives: the resolved VM pairing, provider access, or nothing. */
/**
 * Origins the VM agents' egress must refuse: the app (loopback and, when served, tailnet) and
 * the inventory it reads. The worker turns them into protected hosts and refuses to start
 * when one can't be represented.
 */
function agentProtectedOrigins({ appOrigin, tailnetOrigin, inventoryOrigin }) {
  if (!appOrigin || !inventoryOrigin) {
    throw new Error('protected_origins_unavailable')
  }
  return [appOrigin, tailnetOrigin, inventoryOrigin].filter(Boolean).join(',')
}

/**
 * The agent worker's provider and VM settings. VM agents also get the origins their egress
 * must protect; the worker's own app origin is not passed.
 */
function agentWorkerSettings(resolved, settings, origins) {
  if (resolved.vmPairing) {
    return {
      ...(resolved.evidenceImage === 'original' ? { INTAKE_VM_EVIDENCE_IMAGE: 'original' } : {}),
      INTAKE_VM_EVIDENCE_DELIVERY: resolved.evidenceDelivery,
      INTAKE_VM_PAIR: resolved.vmPairing.pair,
      INTAKE_VM_PORT: resolved.vmPairing.port,
      INTAKE_AGENT_PROTECTED_ORIGINS: agentProtectedOrigins(origins ?? {}),
    }
  }
  if (resolved.mockAgents) {
    return {}
  }
  const names = [
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'INTAKE_CODEX_EXECUTABLE',
    'INTAKE_CLAUDE_EXECUTABLE',
  ]
  return Object.fromEntries(
    names.filter((name) => settings[name]).map((name) => [name, settings[name]]),
  )
}

const INVENTORY_NAMES = {
  fake: 'mock',
  'local-inventree': 'local InvenTree',
  'read-only': 'external InvenTree',
}

/** Each defaulted VM value as `NAME=value`, in the order it was filled in. */
function defaultedValues(resolved) {
  const values = {
    INTAKE_VM_PAIR: resolved.vmPairing?.pair,
    INTAKE_VM_PORT: resolved.vmPairing?.port,
    INTAKE_VM_NAME: resolved.vm?.name,
    INTAKE_VM_GUEST_DIR: GUEST_DIR_DEFAULT_LABEL,
    INTAKE_VM_RUNNER_IMAGE: resolved.vm?.image,
  }
  return resolved.defaulted.map((name) => `${name}=${values[name]}`)
}

/** What the app runs, in the terms of the switches that chose it. */
function startupSummary(targetKind, resolved, { commit } = {}) {
  let access = resolved.readOnly ? 'read-only' : 'writable'
  if (resolved.live) {
    access = 'LIVE: approvals add records to it'
  }
  if (!resolved.readOnly && targetKind === 'local-inventree') {
    access = 'writable: approvals add records to it'
  }
  const where = resolved.agentsInVm ? ' in the VM' : ''
  const lines = [
    `Inventory: ${INVENTORY_NAMES[targetKind]} (${access}).`,
    `Processing: ${resolved.profile}${where}.`,
  ]
  if (commit) {
    lines.push(`Code: commit ${commit.slice(0, 12)}, on main.`)
  }
  if (resolved.access.mode === 'inventree-login') {
    lines.push('Access: sign-in with InvenTree.')
  }
  if (resolved.ignored.length > 0) {
    lines.push(`Ignored because the mock inventory is selected: ${resolved.ignored.join(', ')}.`)
  }
  if (resolved.vm) {
    const afterwards = resolved.vm.keepRunning
      ? 'kept running afterwards'
      : 'stopped with it if this run starts it'
    lines.push(`VM: ${resolved.vm.name}, started with the app and ${afterwards}.`)
  }
  if (resolved.defaulted.length > 0) {
    lines.push(`Defaults used: ${defaultedValues(resolved).join(', ')}.`)
  }
  return `${lines.join('\n')}\n`
}

/** The user-facing settings behind each external-target refusal from the target policy. */
const TARGET_REFUSAL_SETTINGS = {
  development_read_key_required: ['INTAKE_INVENTREE_TOKEN'],
  development_read_target_required: ['INTAKE_INVENTREE_URL', 'INTAKE_CREDENTIAL_REF'],
  invalid_development_target_origin: ['INTAKE_INVENTREE_URL'],
}

/**
 * Runs a target-policy step (`intake-server/src/dev/target.ts`, which owns these fixed codes),
 * naming the settings to fix when it refuses an external target.
 */
function withTargetSettingNames(step, settings = {}) {
  try {
    return step()
  } catch (error) {
    const names = TARGET_REFUSAL_SETTINGS[error?.message]
    if (!names) {
      throw error
    }
    // A derived reference is not something the user set, so it is not named.
    const named = names.filter(
      (name) => name !== 'INTAKE_CREDENTIAL_REF' || present(settings, name),
    )
    throw new DevelopmentSettingsError(
      error.message,
      named.map((name) => ({ name })),
    )
  }
}

/** The refusal code, then one line per named variable; values are never included. */
function settingsRefusalLines(error) {
  const details = error.names.map(({ name, replacement, hint }) => {
    if (replacement) {
      return `  ${name}: use ${replacement}`
    }
    return hint ? `  ${name}: ${hint}` : `  ${name}`
  })
  return [error.message, ...details]
}

/** An absolute guest directory in the form the relay accepts. */
function validGuestDirectory(path) {
  return VM_LAUNCH_FORMS.INTAKE_VM_GUEST_DIR.test(path)
}

module.exports = {
  validGuestDirectory,
  resolveDevelopmentSettings,
  resolveVmSetup,
  targetEnvironment,
  settingsRefusalLines,
  withTargetSettingNames,
  agentProtectedOrigins,
  agentWorkerSettings,
  startupSummary,
  DevelopmentSettingsError,
  refuseRetiredSettings,
  switchValue,
}
