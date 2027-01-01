/**
 * The servers `pnpm dev:connect` saved, and how the launcher's commands choose one. A chosen
 * server becomes the settings an env file would hold, so everything after this treats it alike.
 */
const { randomUUID } = require('node:crypto')
const { mkdir, readdir, realpath, rename, rm, stat, writeFile } = require('node:fs/promises')
const { join, resolve } = require('node:path')
const { pathToFileURL } = require('node:url')
const { developmentEnvironment } = require('./environment.cjs')
const { claimSupervisorLock } = require('./supervisor-lock.cjs')
const { refuseRetiredSettings, switchValue } = require('./settings.cjs')

const repository = resolve(__dirname, '../..')
const DEFAULT_NAME = 'default'
const NAME = /^[a-z0-9][a-z0-9-]{0,31}$/

/** What a saved server decides for itself, whatever the operator's settings say. */
const REPLACED_SETTINGS = [
  'INTAKE_USE_MOCK_INVENTREE',
  'INTAKE_USE_LOCAL_INVENTREE',
  'INTAKE_INVENTREE_URL',
  'INTAKE_INVENTREE_TOKEN',
  'INTAKE_INVENTREE_READ_ONLY',
  'INTAKE_INVENTREE_WRITE_ORIGIN',
  'INTAKE_INVENTREE_WRITER_TOKEN_FILE',
  'INTAKE_CREDENTIAL_REF',
  'INTAKE_ACCESS_MODE',
  'INTAKE_SIGN_IN_ISSUER',
  'INTAKE_SIGN_IN_CLIENT_ID',
  'INTAKE_SECRETS_DIR',
  'INTAKE_APP_STATE',
]

function refusal(code, details) {
  return Object.assign(new Error(code), { details })
}

const repair = (name) =>
  `Run \`pnpm dev:connect${name === DEFAULT_NAME ? '' : ` --server ${name}`}\` to set it up again.`

const identity = () =>
  import(pathToFileURL(join(repository, 'intake-server/src/dev/pg-identity.ts')).href)

function requireServerName(name) {
  if (!NAME.test(name)) {
    throw refusal('invalid_server_name', [
      'A server name is up to 32 lower-case letters, digits and hyphens, and starts with a letter or digit.',
    ])
  }
  return name
}

/** Where saved servers live: beside the launcher's other private state. */
async function serversDirectory(settings) {
  return join((await identity()).stateDirectory(settings), 'servers')
}

async function readJson(path) {
  const text = await (await identity()).readPrivateFile(path)
  return text === undefined ? undefined : JSON.parse(text)
}

const line = (text) => (text ?? '').trim()

function validServer(server) {
  const { version, address, clientId, approvals, writerUserId } = server ?? {}
  return (
    version === 1 &&
    typeof address === 'string' &&
    URL.canParse(address) &&
    new URL(address).origin === address &&
    typeof clientId === 'string' &&
    clientId !== '' &&
    typeof approvals === 'boolean' &&
    (!approvals || typeof writerUserId === 'string')
  )
}

const pathsOf = (directory, name) => {
  const root = join(directory, name)
  const secrets = join(root, 'secrets')
  return {
    root,
    secrets,
    server: join(root, 'server.json'),
    reader: join(root, 'reader-token'),
    writer: join(root, 'writer-token'),
    clientSecret: join(secrets, 'sign-in-client-secret'),
  }
}

/** A saved server with its secrets, or undefined when none has the name. */
async function readServer(directory, name) {
  const paths = pathsOf(directory, name)
  const damaged = refusal('saved_server_unusable', [
    `The saved server ${name} is incomplete or unreadable. ${repair(name)}`,
  ])
  let server
  try {
    server = await readJson(paths.server)
  } catch {
    throw damaged
  }
  if (server === undefined) {
    return undefined
  }
  const { readPrivateFile } = await identity()
  const [readerToken, clientSecret, writerToken] = await Promise.all(
    [paths.reader, paths.clientSecret, paths.writer].map((path) => readPrivateFile(path)),
  ).catch(() => {
    throw damaged
  })
  const complete =
    validServer(server) &&
    line(readerToken) &&
    line(clientSecret) &&
    (!server.approvals || line(writerToken))
  if (!complete) {
    throw damaged
  }
  return {
    ...server,
    readerToken: line(readerToken),
    clientSecret: line(clientSecret),
    ...(server.approvals ? { writerToken: line(writerToken) } : {}),
    paths,
  }
}

const defaultsPath = (directory) => join(directory, 'defaults.json')

async function readDefaults(directory) {
  let defaults
  try {
    defaults = await readJson(defaultsPath(directory))
  } catch {
    // Refused below, like one with the wrong shape.
    defaults = null
  }
  const checkouts = defaults === undefined ? {} : defaults?.checkouts
  const valid =
    checkouts &&
    typeof checkouts === 'object' &&
    Object.values(checkouts).every(
      (entry) =>
        typeof entry?.server === 'string' && NAME.test(entry.server) && Number.isFinite(entry.made),
    )
  if (!valid) {
    throw refusal('saved_servers_unreadable', [
      `${defaultsPath(directory)} can't be read. Remove it, then run \`pnpm dev:connect\` in each checkout that used a saved server.`,
    ])
  }
  return checkouts
}

async function replaceFile(path, content) {
  const temporary = `${path}.${randomUUID()}.tmp`
  await writeFile(temporary, content, { mode: 0o600, flag: 'wx' })
  await rename(temporary, path)
}

/** When a checkout's folder was made, which tells it from a later one at the same path. */
const madeAt = async (path) => Math.floor((await stat(path)).birthtimeMs)

/** Makes a saved server the one plain `pnpm dev` uses in this checkout. */
async function setDefaultServer(directory, checkout, name) {
  const path = await realpath(checkout)
  const checkouts = {
    ...(await readDefaults(directory)),
    [path]: { server: name, made: await madeAt(path) },
  }
  await replaceFile(defaultsPath(directory), `${JSON.stringify({ version: 1, checkouts })}\n`)
}

/** This checkout's server, or `former` when an earlier checkout at the same path chose it. */
async function defaultServer(directory, checkout) {
  const checkouts = await readDefaults(directory)
  const path = await realpath(checkout)
  const entry = Object.hasOwn(checkouts, path) ? checkouts[path] : undefined
  if (!entry) {
    return {}
  }
  return entry.made === (await madeAt(path)) ? { name: entry.server } : { former: entry.server }
}

/** Holds a saved server while an app uses it or `pnpm dev:connect` changes it. */
async function claimServer(directory, name) {
  // Beside the server's own folder, which connecting again replaces.
  const lock = join(directory, `${name}.lock`)
  await mkdir(lock, { recursive: true, mode: 0o700 })
  try {
    return await claimSupervisorLock(lock, { log: () => {} })
  } catch (error) {
    if (error.message !== 'development_supervisor_lock_exists_inspect_owned_state') {
      throw error
    }
    throw refusal('saved_server_in_use', [
      `The saved server ${name} is being used by a running \`pnpm dev\`, or changed by \`pnpm dev:connect\`. Stop that first.`,
    ])
  }
}

/** Removes what an interrupted save left, which holds tokens. The caller holds the server. */
async function removeLeftovers(directory, name) {
  for (const entry of await readdir(directory)) {
    if (entry.startsWith(`.${name}.`)) {
      await rm(join(directory, entry), { recursive: true, force: true })
    }
  }
}

/**
 * Saves a checked server whole: a new folder is filled, then swapped for the old one. The caller
 * holds the server. `writeSecret` writes one owner-only file.
 */
async function saveServer(directory, name, server, writeSecret) {
  const { readerToken, clientSecret, writerToken, ...facts } = server
  const fresh = `.${name}.${randomUUID()}`
  const paths = pathsOf(directory, fresh)
  const old = join(directory, `.${name}.${randomUUID()}`)
  try {
    await mkdir(paths.secrets, { recursive: true, mode: 0o700 })
    await writeSecret(paths.secrets, 'sign-in-client-secret', clientSecret)
    await writeSecret(paths.root, 'reader-token', readerToken)
    if (facts.approvals) {
      await writeSecret(paths.root, 'writer-token', writerToken)
    }
    await writeSecret(paths.root, 'server.json', `${JSON.stringify({ version: 1, ...facts })}\n`)
    await rename(join(directory, name), old).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
    await rename(paths.root, join(directory, name))
  } finally {
    await Promise.all([paths.root, old].map((path) => rm(path, { recursive: true, force: true })))
  }
}

/** The setting that already chooses an inventory, if any. A switch set to false chooses nothing. */
function inventorySetting(settings) {
  for (const name of ['INTAKE_USE_MOCK_INVENTREE', 'INTAKE_USE_LOCAL_INVENTREE']) {
    if (switchValue(settings, name) === true) {
      return name
    }
  }
  return settings.INTAKE_INVENTREE_URL ? 'INTAKE_INVENTREE_URL' : undefined
}

/** The settings a saved server stands for. Explicit read-only access is never widened. */
function serverSettings(settings, server) {
  const readOnly = switchValue(settings, 'INTAKE_INVENTREE_READ_ONLY') === true
  const writes = server.approvals && !readOnly
  const kept = Object.fromEntries(
    Object.entries(settings).filter(([name]) => !REPLACED_SETTINGS.includes(name)),
  )
  return {
    ...kept,
    INTAKE_INVENTREE_URL: server.address,
    INTAKE_INVENTREE_TOKEN: server.readerToken,
    INTAKE_ACCESS_MODE: 'inventree-login',
    INTAKE_SIGN_IN_CLIENT_ID: server.clientId,
    INTAKE_SECRETS_DIR: server.paths.secrets,
    INTAKE_INVENTREE_READ_ONLY: writes ? 'false' : 'true',
    ...(writes
      ? {
          INTAKE_INVENTREE_WRITE_ORIGIN: server.address,
          INTAKE_INVENTREE_WRITER_TOKEN_FILE: server.paths.writer,
          // A live app refuses scripted agents, so only an explicit choice of them is kept.
          INTAKE_USE_MOCK_AI_AGENTS: settings.INTAKE_USE_MOCK_AI_AGENTS || 'false',
        }
      : {}),
  }
}

/** The operator's settings a saved server replaced, as names. */
function replacedSettings(settings) {
  return REPLACED_SETTINGS.filter(
    (name) =>
      settings[name] &&
      // Asking for read-only access is followed, not replaced.
      !(name === 'INTAKE_INVENTREE_READ_ONLY' && switchValue(settings, name) === true),
  )
}

/**
 * Chooses the server: one named, else the inventory the settings choose, else this checkout's
 * default. `hold` keeps it from being changed until `release`. Nothing falls back to the mock once
 * a server has been chosen.
 */
async function useSavedServer(settings, { server, hold = false, checkout = repository } = {}) {
  // First, so a saved server can't hide a setting that must be refused.
  refuseRetiredSettings(settings)
  const unchanged = { settings, lines: [], release: async () => {} }
  const directory = await serversDirectory(settings)
  let name = server ?? (settings.INTAKE_SERVER || undefined)
  const named = name !== undefined
  if (name === undefined) {
    // An empty env file asks for a clean start, which no checkout's own choice may change.
    const chosenHere =
      settings.INTAKE_ENV_FILE === '' ? {} : await defaultServer(directory, checkout)
    name = chosenHere.name
    if (name === undefined) {
      const { former } = chosenHere
      const why = `Saved server ${former} isn't used, because this checkout is newer than that choice. Run \`pnpm dev:connect --server ${former}\` to use it here.`
      return { ...unchanged, lines: former ? [why] : [] }
    }
    const chosen = inventorySetting(settings)
    if (chosen) {
      const why = `Saved server ${name} isn't used, because ${chosen} is set.`
      return { ...unchanged, lines: [why] }
    }
  }
  requireServerName(name)
  // Checked before the lock, so a mistyped name leaves nothing behind.
  const missing = refusal('saved_server_missing', [
    `No server is saved as ${name}. ${repair(name)}`,
    ...(named
      ? []
      : [
          'To use the mock in this checkout instead, set INTAKE_USE_MOCK_INVENTREE=true in `.env`.',
        ]),
  ])
  if (!(await readServer(directory, name))) {
    throw missing
  }
  const release = hold ? await claimServer(directory, name) : unchanged.release
  try {
    // Read again once held: it may have been replaced meanwhile.
    const saved = await readServer(directory, name)
    if (!saved) {
      throw missing
    }
    const replaced = replacedSettings(settings)
    return {
      settings: serverSettings(settings, saved),
      lines: [
        `Server: ${name}, saved by \`pnpm dev:connect\`.`,
        ...(replaced.length > 0 ? [`Ignored for that server: ${replaced.join(', ')}.`] : []),
      ],
      release,
    }
  } catch (error) {
    await release()
    throw error
  }
}

/** The settings of a command that works on the app `pnpm dev` would start, which it names. */
async function savedServerEnvironment(
  log = (text) => process.stderr.write(text),
  environment = () => developmentEnvironment(repository),
) {
  const { settings, lines } = await useSavedServer(await environment())
  lines.forEach((text) => log(`${text}\n`))
  return settings
}

module.exports = {
  DEFAULT_NAME,
  claimServer,
  inventorySetting,
  readServer,
  removeLeftovers,
  requireServerName,
  savedServerEnvironment,
  saveServer,
  serversDirectory,
  setDefaultServer,
  useSavedServer,
}
