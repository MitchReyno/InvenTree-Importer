const {
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} = require('node:fs/promises')
const { join } = require('node:path')
const { createHash, createHmac, randomBytes } = require('node:crypto')

const PROJECT = 'bench-inventree-dev'
const OWNER_LABEL = 'bench-intake.owner'
const OWNER = 'inventree-dev'
// InvenTree 1.7.8 (API 570), the release `inventree-1.7.8/` was recorded from.
const IMAGE =
  'inventree/inventree@sha256:01d8279b07bf3aa61c9f56f54fbd43f7ea73814ab14185e7ae86c61fcdb0d3f7'
const ORIGIN = 'http://127.0.0.1:4320'
// Where the app receives sign-ins: `pnpm dev`'s default origin and the API's own.
const REDIRECT_URIS = [
  'http://127.0.0.1:4330/api/v1/session/callback',
  'http://127.0.0.1:4310/api/v1/session/callback',
]
const DB_VOLUME = 'bench-inventree-dev-db'
const DATA_VOLUME = 'bench-inventree-dev-data'
// Caddy in front of gunicorn, as InvenTree's own deployment runs it, so `/media/` downloads work.
const PROXY_IMAGE = 'caddy@sha256:4c6e91c6ed0e2fa03efd5b44747b625fec79bc9cd06ac5235a779726618e530d'
const INVENTREE_SERVICES = [
  'inventree-server',
  'inventree-worker',
  'inventree-init',
  'inventree-proxy',
]
const FILES = {
  state: 'inventree-dev.json',
  env: 'inventree.env',
  initEnv: 'inventree-init.env',
  lock: 'inventree-dev.lock',
  serverState: 'inventree-db.json',
  serverEnv: 'inventree-db.env',
}
// A fresh database or a new image migrates from scratch. A later init that is still needed only checks.
const INIT_TIMEOUT_MS = { first: 600_000, later: 120_000 }
// Written on the data volume at the end of init. The probe mounts that volume at /data.
const READY_STAMP = '.bench-intake-ready'
const READY_PROBE = [
  `if [ -d /data/static ] && [ -n "$(find /data/static -type f -print | head -n 1)" ] && [ -f /data/${READY_STAMP} ]; then`,
  `cat /data/${READY_STAMP}`,
  'else exit 1',
  'fi',
].join('\n')

class InventreeDevError extends Error {}
const refuse = (code) => new InventreeDevError(code)

function composeArgs(ctx, ...args) {
  return ['compose', '-f', join(ctx.composeDir, 'compose.yaml'), '-p', PROJECT, ...args]
}

/** The compose subcommand of a recorded docker call; the init run is named separately. */
function composeSubcommand(args) {
  if (args[0] !== 'compose') return undefined
  const sub = args[args.indexOf('-p') + 2]
  return sub === 'up' && args[args.length - 1] === 'inventree-init' ? 'up-init' : sub
}

function labels(value) {
  if (value && typeof value === 'object') return value
  return Object.fromEntries(
    String(value ?? '')
      .split(',')
      .filter(Boolean)
      .map((pair) => {
        const index = pair.indexOf('=')
        return index < 0 ? [pair, ''] : [pair.slice(0, index), pair.slice(index + 1)]
      }),
  )
}

function jsonLines(text) {
  return String(text ?? '')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
}

async function docker(ctx, args, options) {
  const result = await ctx.docker(args, options)
  if (result.status !== 0 && !options?.allowFailure) {
    throw refuse(options?.code ?? 'docker_command_failed')
  }
  return result
}

async function readPrivate(path, maxBytes = 16384) {
  let stat
  try {
    stat = await lstat(path)
  } catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw refuse('private_owned_state_required')
  }
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.uid !== process.getuid?.() ||
    stat.mode & 0o077 ||
    stat.size > maxBytes
  ) {
    throw refuse('private_owned_state_required')
  }
  return readFile(path, 'utf8')
}

async function writePrivate(path, content) {
  const temporary = `${path}.${randomBytes(6).toString('hex')}`
  await writeFile(temporary, content, { mode: 0o600, flag: 'wx' })
  await rename(temporary, path)
}

async function privateDirectory(path) {
  await mkdir(path, { recursive: true, mode: 0o700 })
  const stat = await lstat(path)
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.mode & 0o077) {
    throw refuse('private_development_directory_required')
  }
}

const HEX = (length) => new RegExp(`^[a-f0-9]{${length}}$`)
/** An API token since InvenTree 1.7: the identifier it stores, the secret it doesn't, and a date. */
const TOKEN = /^inv-2-([a-f0-9]{20})\.([a-f0-9]{40})-\d{8}$/
/** An API token from before 1.7, which only an instance made by an earlier image has. */
const EARLIER_TOKEN = /^inv-[A-Za-z0-9]{20,80}-\d{8}$/

function validSignIn(signIn) {
  return (
    HEX(40).test(signIn?.client_id ?? '') &&
    HEX(64).test(signIn?.client_secret ?? '') &&
    HEX(24).test(signIn?.owner_password ?? '') &&
    HEX(24).test(signIn?.limited_password ?? '')
  )
}

function newSignIn() {
  return {
    client_id: randomBytes(20).toString('hex'),
    client_secret: randomBytes(32).toString('hex'),
    owner_password: randomBytes(12).toString('hex'),
    limited_password: randomBytes(12).toString('hex'),
  }
}

function validState(state) {
  return (
    state &&
    state.version === 1 &&
    HEX(32).test(state.instance_id) &&
    /^inventree\/inventree@sha256:[a-f0-9]{64}$/.test(state.image) &&
    HEX(48).test(state.db_password) &&
    HEX(64).test(state.secret_key) &&
    HEX(24).test(state.admin_password) &&
    typeof state.initialized === 'boolean' &&
    // Absent from a state written before the sign-in client existed.
    (state.sign_in === undefined || validSignIn(state.sign_in)) &&
    (state.tokens === null ||
      (TOKEN.test(state.tokens?.reader ?? '') && TOKEN.test(state.tokens?.writer ?? '')))
  )
}

async function volumes(ctx) {
  return jsonLines((await docker(ctx, ['volume', 'ls', '--format', 'json'])).stdout)
}

/** A reserved volume must carry our label; returns whether it exists. */
async function ownedVolume(ctx, name) {
  const found = (await volumes(ctx)).find((row) => row.Name === name)
  if (found && labels(found.Labels)[OWNER_LABEL] !== OWNER) throw refuse('service_not_owned')
  return Boolean(found)
}

/**
 * Whether an image from before 1.7 made the instance. It is wiped for 1.7, never upgraded in place,
 * and only a person decides that. One whose first init never finished has no tokens to tell by, so
 * any other image counts: its server never started, and a reset loses nothing.
 */
function madeEarlier(state) {
  const unfinished = state?.tokens === null && state.image !== IMAGE
  return unfinished || EARLIER_TOKEN.test(state?.tokens?.reader ?? '')
}

async function readState(ctx) {
  const text = await readPrivate(join(ctx.stateDir, FILES.state))
  if (text === undefined) return undefined
  let state
  try {
    state = JSON.parse(text)
  } catch {
    throw refuse('invalid_inventree_dev_state')
  }
  if (madeEarlier(state)) {
    // Never on stdout, and without backticks: a shell evaluates what `env` prints.
    ctx.warn(
      'This local InvenTree needs a reset, because an earlier image made it and it is not upgraded. Add --database-server to wipe the intake databases too. To wipe it and start again, run:\n  pnpm dev:inventree:reset --write',
    )
    throw refuse('inventree_dev_reset_required')
  }
  if (!validState(state)) throw refuse('invalid_inventree_dev_state')
  return state
}

async function saveState(ctx, state) {
  await writePrivate(join(ctx.stateDir, FILES.state), JSON.stringify(state))
}

/** Loads the instance's private state, creating it only when no instance data exists. */
async function ensureState(ctx) {
  await privateDirectory(ctx.stateDir)
  const existing = await readState(ctx)
  if (existing) return existing
  if (await ownedVolume(ctx, DATA_VOLUME)) {
    throw refuse('inventree_dev_state_missing_for_existing_volume')
  }
  const state = newInstance(randomBytes(16).toString('hex'))
  await saveState(ctx, state)
  return state
}

/** An instance that has not been set up yet: new secrets, and no tokens until init issues them. */
function newInstance(instanceId) {
  return {
    version: 1,
    instance_id: instanceId,
    image: IMAGE,
    db_password: randomBytes(24).toString('hex'),
    secret_key: randomBytes(32).toString('hex'),
    admin_password: randomBytes(12).toString('hex'),
    initialized: false,
    tokens: null,
    sign_in: newSignIn(),
  }
}

function secretsOf(ctx, state) {
  return [
    state?.db_password,
    state?.secret_key,
    state?.admin_password,
    state?.tokens?.reader,
    state?.tokens?.writer,
    state?.sign_in?.client_secret,
    state?.sign_in?.owner_password,
    state?.sign_in?.limited_password,
    ...(ctx.extraSecrets ?? []),
  ].filter(Boolean)
}

function redact(text, secrets) {
  let output = String(text ?? '')
  for (const secret of secrets) output = output.split(secret).join('[redacted]')
  return output
}

async function writeEnvFiles(ctx, state) {
  // Server and worker get only what they need; the admin password and tokens go to init alone.
  await writePrivate(
    join(ctx.stateDir, FILES.env),
    `INVENTREE_DB_PASSWORD=${state.db_password}\nINVENTREE_SECRET_KEY=${state.secret_key}\n`,
  )
  await writePrivate(
    join(ctx.stateDir, FILES.initEnv),
    [
      `INVENTREE_ADMIN_PASSWORD=${state.admin_password}`,
      `BENCH_INTAKE_READER_TOKEN=${state.tokens?.reader ?? ''}`,
      `BENCH_INTAKE_WRITER_TOKEN=${state.tokens?.writer ?? ''}`,
      `BENCH_INTAKE_IMAGE=${IMAGE}`,
      `BENCH_INTAKE_CLIENT_ID=${state.sign_in.client_id}`,
      `BENCH_INTAKE_CLIENT_SECRET=${state.sign_in.client_secret}`,
      `BENCH_INTAKE_OWNER_PASSWORD=${state.sign_in.owner_password}`,
      `BENCH_INTAKE_LIMITED_PASSWORD=${state.sign_in.limited_password}`,
      `BENCH_INTAKE_REDIRECT_URIS=${REDIRECT_URIS.join(' ')}`,
      '',
    ].join('\n'),
  )
}

/** One checkout drives the InvenTree services; the shared database may come from any. */
async function assertCheckout(ctx) {
  const rows = jsonLines(
    (
      await docker(ctx, [
        'ps',
        '-a',
        '--filter',
        `label=com.docker.compose.project=${PROJECT}`,
        '--format',
        'json',
      ])
    ).stdout,
  )
  for (const row of rows) {
    const values = labels(row.Labels)
    if (
      INVENTREE_SERVICES.includes(values['com.docker.compose.service']) &&
      values['com.docker.compose.project.working_dir'] !== ctx.composeDir
    ) {
      ctx.log(
        `The InvenTree services belong to another checkout (${values['com.docker.compose.project.working_dir']}); run \`pnpm dev:inventree down\` there first.`,
      )
      throw refuse('inventree_dev_owned_by_other_checkout')
    }
  }
}

async function ensureDatabase(ctx, state) {
  const role = await ctx.query("SELECT 1 FROM pg_roles WHERE rolname='inventree'")
  await ctx.query(
    role.rowCount
      ? `ALTER ROLE inventree LOGIN PASSWORD '${state.db_password}' NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 20`
      : `CREATE ROLE inventree LOGIN PASSWORD '${state.db_password}' NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT 20`,
  )
  const database = await ctx.query("SELECT 1 FROM pg_database WHERE datname='inventree'")
  if (!database.rowCount) await ctx.query('CREATE DATABASE inventree OWNER inventree')
  await ctx.query('REVOKE CONNECT ON DATABASE inventree FROM PUBLIC')
  await ctx.query('GRANT CONNECT ON DATABASE inventree TO inventree')
  return { created: !database.rowCount }
}

async function logTail(ctx, service, state) {
  const logs = await ctx.docker(composeArgs(ctx, 'logs', '--no-color', '--tail', '40', service), {
    allowFailure: true,
  })
  ctx.log(redact(`${logs.stdout ?? ''}${logs.stderr ?? ''}`, secretsOf(ctx, state)))
}

async function bootstrapSha256(composeDir) {
  const bytes = await readFile(join(composeDir, 'scripts/bootstrap.py'))
  return createHash('sha256').update(bytes).digest('hex')
}

function stampMatches(stamp, digest) {
  return (
    stamp?.image === IMAGE &&
    stamp?.bootstrap_sha256 === digest &&
    stamp?.redirect_uris === REDIRECT_URIS.join(' ') &&
    Number.isInteger(stamp?.migrations) &&
    stamp.migrations > 0
  )
}

/** A missing stamp, empty static tree, or unreadable volume means init has not finished. */
async function readReadyStamp(ctx) {
  const result = await ctx.docker(
    [
      'run',
      '--rm',
      '--pull',
      'never',
      '--network',
      'none',
      '--entrypoint',
      '/bin/sh',
      '-v',
      `${DATA_VOLUME}:/data:ro`,
      IMAGE,
      '-c',
      READY_PROBE,
    ],
    { allowFailure: true, quiet: true },
  )
  if (result.status !== 0) {
    return undefined
  }
  try {
    return JSON.parse(result.stdout)
  } catch {
    return undefined
  }
}

/** The identifier and the digest of its secret, which are all InvenTree keeps of a token. */
function storedToken(token, secretKey) {
  const [, identifier, secret] = TOKEN.exec(token)
  return [identifier, createHmac('sha256', secretKey).update(secret).digest('hex')]
}

/**
 * The same check bootstrap uses before it reuses a token. A lookup failure means that
 * state is gone, so init runs again rather than starting the server on it.
 */
async function tokensStillValid(ctx, state) {
  try {
    const result = await ctx.query(
      `SELECT owner.username
       FROM users_apitoken AS token
       JOIN auth_user AS owner ON owner.id = token.user_id
       WHERE token.name = 'bench-intake-dev'
         AND NOT token.revoked
         AND token.expiry > CURRENT_DATE
         AND (
           (owner.username = 'intake-reader' AND token.key = $1 AND token.hmac_digest = $2)
           OR (owner.username = 'intake-writer' AND token.key = $3 AND token.hmac_digest = $4)
         )`,
      {
        database: 'inventree',
        values: [
          ...storedToken(state.tokens.reader, state.secret_key),
          ...storedToken(state.tokens.writer, state.secret_key),
        ],
      },
    )
    const names = new Set((result.rows ?? []).map((row) => row.username))
    return names.has('intake-reader') && names.has('intake-writer')
  } catch {
    return false
  }
}

/** The stamp's count is the migration set init left. A restored or newer database will not match. */
async function migrationsMatch(ctx, stamp) {
  try {
    const result = await ctx.query('SELECT COUNT(*)::int AS applied FROM django_migrations', {
      database: 'inventree',
    })
    return Number(result.rows?.[0]?.applied) === stamp.migrations
  } catch {
    return false
  }
}

/**
 * New InvenTree migrations arrive only with a new image. Same image, live tokens, collected
 * static files and the migration count init recorded mean migrate and collectstatic already ran.
 */
async function needsInit(ctx, state, database) {
  if (database.created || !state.initialized || state.image !== IMAGE || !state.tokens) {
    return true
  }
  const tokensValid = await tokensStillValid(ctx, state)
  if (!tokensValid) {
    return true
  }
  const stamp = await readReadyStamp(ctx)
  const digest = await bootstrapSha256(ctx.composeDir)
  if (!stampMatches(stamp, digest)) {
    return true
  }
  const applied = await migrationsMatch(ctx, stamp)
  return !applied
}

async function runInit(ctx, state, { fresh = false } = {}) {
  const removeInit = () =>
    ctx.docker(composeArgs(ctx, 'rm', '-fsv', 'inventree-init'), { allowFailure: true })
  await removeInit()
  // A run killed mid-handoff can leave tokens behind; sweep them before the next.
  for (const entry of await readdir(ctx.stateDir)) {
    if (entry.startsWith('handoff-'))
      await rm(join(ctx.stateDir, entry), { recursive: true, force: true })
  }
  // A new image digest migrates like a first run.
  const upgrading = state.image !== IMAGE
  const handoff = await mkdtemp(join(ctx.stateDir, 'handoff-'))
  try {
    const result = await ctx.docker(
      composeArgs(ctx, 'up', '--no-deps', '--exit-code-from', 'inventree-init', 'inventree-init'),
      {
        // A new database or image migrates from scratch, like a first run.
        timeoutMs:
          state.initialized && !upgrading && !fresh ? INIT_TIMEOUT_MS.later : INIT_TIMEOUT_MS.first,
        quiet: true,
      },
    )
    if (result.status !== 0) {
      await logTail(ctx, 'inventree-init', state)
      throw refuse(result.timedOut ? 'inventree_init_timed_out' : 'inventree_init_failed')
    }
    const file = join(handoff, 'tokens.json')
    await docker(
      ctx,
      composeArgs(ctx, 'cp', 'inventree-init:/tmp/bench-intake-tokens.json', file),
      {
        code: 'inventree_token_handoff_failed',
      },
    )
    const tokens = JSON.parse((await readPrivate(file)) ?? 'null')
    if (!TOKEN.test(tokens?.reader ?? '') || !TOKEN.test(tokens?.writer ?? '')) {
      throw refuse('inventree_token_handoff_failed')
    }
    state.tokens = { reader: tokens.reader, writer: tokens.writer }
    state.initialized = true
    state.image = IMAGE
    await saveState(ctx, state)
  } finally {
    await rm(handoff, { recursive: true, force: true })
    await removeInit()
  }
}

async function lockHolder(path) {
  try {
    const holder = JSON.parse(await readFile(path, 'utf8'))
    return Number.isInteger(holder.pid) && typeof holder.nonce === 'string' ? holder : null
  } catch (error) {
    return error.code === 'ENOENT' ? undefined : null
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code !== 'ESRCH'
  }
}

/** One `up`, `seed` or `reset` at a time; the lock appears whole or not at all. */
async function withLock(ctx, action) {
  await privateDirectory(ctx.stateDir)
  const path = join(ctx.stateDir, FILES.lock)
  const nonce = randomBytes(16).toString('hex')
  const draft = `${path}.${nonce}`
  await writeFile(draft, JSON.stringify({ pid: process.pid, nonce }), { mode: 0o600, flag: 'wx' })
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        await link(draft, path)
        break
      } catch (error) {
        if (error.code !== 'EEXIST' || attempt > 0) throw refuse('inventree_dev_lock_held')
      }
      await ctx.lockRace?.('before-read')
      // An unreadable or half-written lock is treated as held; only a dead holder is replaced.
      const holder = await lockHolder(path)
      if (holder === undefined) continue // released meanwhile: just retry
      if (holder === null || alive(holder.pid)) throw refuse('inventree_dev_lock_held')
      await ctx.lockRace?.('after-read')
      const aside = `${path}.stale-${nonce}`
      try {
        await rename(path, aside)
      } catch (error) {
        if (error.code !== 'ENOENT') throw error
        continue
      }
      await ctx.lockRace?.('after-rename')
      if ((await lockHolder(aside))?.nonce !== holder.nonce) {
        // A newer lock replaced the stale one; restore it without overwriting any later one.
        try {
          await link(aside, path)
        } catch {
          // A third run locked in the gap. Keep the moved lock for inspection and stop loudly.
          throw refuse('inventree_dev_lock_contended')
        }
        await rm(aside, { force: true })
        throw refuse('inventree_dev_lock_held')
      }
      await rm(aside, { force: true })
    }
  } finally {
    await rm(draft, { force: true })
  }
  try {
    return await action()
  } finally {
    if ((await lockHolder(path))?.nonce === nonce) await rm(path, { force: true })
  }
}

async function upUnlocked(ctx, options = {}) {
  await ctx.startServices()
  await assertCheckout(ctx)
  await ownedVolume(ctx, DATA_VOLUME)
  const state = await ensureState(ctx)
  const signInMissing = !state.sign_in
  // Saved only once init has created the client, so a failure before that runs init again.
  state.sign_in ??= newSignIn()
  await writeEnvFiles(ctx, state)
  const database = await ensureDatabase(ctx, state)
  if (state.image !== IMAGE) {
    // The old image must not keep serving while init migrates the schema for the new one.
    await docker(ctx, composeArgs(ctx, 'rm', '-fsv', 'inventree-server', 'inventree-worker'))
  }
  if (signInMissing || (await needsInit(ctx, state, database))) {
    await runInit(ctx, state, { fresh: database.created })
    // The init run passed the tokens it reused or issued; keep init's env in step for next time.
    await writeEnvFiles(ctx, state)
  } else {
    ctx.log(
      'InvenTree is already initialized for this image; skipped migrate, static files and bootstrap.',
    )
  }
  const started = (...services) =>
    ctx.docker(
      composeArgs(ctx, 'up', '-d', '--no-deps', '--wait', '--wait-timeout', '60', ...services),
      { quiet: true },
    )
  // The proxy starts only once the server it passes requests to is healthy.
  const server = await started('inventree-server', 'inventree-worker')
  if (server.status !== 0) {
    await logTail(ctx, 'inventree-server', state)
    throw refuse('inventree_server_unhealthy')
  }
  const proxy = await started('inventree-proxy')
  if (proxy.status !== 0) {
    await logTail(ctx, 'inventree-proxy', state)
    throw refuse('inventree_proxy_unhealthy')
  }
  if (options.seed !== false) await ctx.seed(state)
  ctx.log(
    `Local InvenTree ready at ${ORIGIN} (admin user: admin). Show credentials with \`pnpm dev:credentials\`.`,
  )
  return state
}

const up = (ctx, options) => withLock(ctx, () => upUnlocked(ctx, options))

async function seedCommand(ctx) {
  return withLock(ctx, async () => {
    const state = await readState(ctx)
    if (!state?.tokens) throw refuse('inventree_dev_not_ready_run_up')
    await ctx.seed(state)
  })
}

async function down(ctx) {
  await docker(ctx, composeArgs(ctx, 'rm', '-fsv', ...INVENTREE_SERVICES))
  ctx.log('InvenTree stopped; the shared inventree-db keeps running for intake.')
}

/** Namespaces whose supervisor.lock names a live process (or cannot be read). */
async function supervisorLocks(ctx, prefix = '') {
  const roots = new Set([ctx.stateDir, join(ctx.home, '.local/state/bench-intake')])
  const held = []
  for (const root of roots) {
    let entries = []
    try {
      entries = await readdir(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries.filter(
      (item) => item.isDirectory() && item.name.startsWith(prefix),
    )) {
      const lock = join(root, entry.name, 'supervisor.lock')
      let text
      try {
        text = await readFile(lock, 'utf8')
      } catch {
        continue
      }
      let pid
      try {
        pid = JSON.parse(text).pid
      } catch {}
      if (!Number.isInteger(pid) || alive(pid)) held.push(join(root, entry.name))
    }
  }
  return held
}

/**
 * Wipes InvenTree and starts it again. A new ID makes the next app start in a fresh namespace.
 * `keepApp` keeps the ID, and so the app with its settings. Its batches must be gone first, since
 * they name records the reset removes.
 */
async function reset(ctx, options = {}) {
  if (!options.write) throw refuse('reset_requires_write')
  if (options.databaseServer && ctx.env.INTAKE_APP_STATE) {
    throw refuse('reset_refused_explicit_app_state')
  }
  // Any app may use the database server; only local-inventree apps read this instance.
  const apps = () => supervisorLocks(ctx, options.databaseServer ? '' : 'local-inventree-')
  const running = await apps()
  const resume = running.length > 0 ? await ctx.pauseApps(running) : async () => {}
  try {
    await resetPaused(ctx, options, apps)
  } finally {
    // After the lock is released: a starting app brings InvenTree up, which takes it.
    await resume()
  }
}

async function resetPaused(ctx, options, apps) {
  return withLock(ctx, async () => {
    const held = await apps()
    if (held.length) {
      ctx.log(
        `A development app may be using ${options.databaseServer ? 'the database server' : 'this InvenTree'}:\n${held.map((path) => `  ${path}`).join('\n')}`,
      )
      throw refuse('reset_refused_supervisor_running')
    }
    const kept = options.keepApp ? await readState(ctx) : undefined
    if (options.keepApp && !kept) throw refuse('inventree_dev_not_ready_run_up')
    const hasData = await ownedVolume(ctx, DATA_VOLUME)
    const hasDatabase = await ownedVolume(ctx, DB_VOLUME)
    await docker(ctx, composeArgs(ctx, 'rm', '-fsv', ...INVENTREE_SERVICES))
    if (options.databaseServer) {
      await docker(ctx, composeArgs(ctx, 'rm', '-fsv', 'inventree-db'))
      if (hasDatabase) await docker(ctx, ['volume', 'rm', DB_VOLUME])
      for (const file of [FILES.serverState, FILES.serverEnv]) {
        await rm(join(ctx.stateDir, file), { force: true })
      }
    } else if (hasDatabase) {
      await ctx.startServices()
      await ctx.query('DROP DATABASE IF EXISTS inventree WITH (FORCE)')
      await ctx.query('DROP ROLE IF EXISTS inventree')
    }
    if (hasData) await docker(ctx, ['volume', 'rm', DATA_VOLUME])
    // Replaced rather than removed, so a start that fails after this keeps the ID.
    if (kept) await saveState(ctx, newInstance(kept.instance_id))
    for (const file of [...(kept ? [] : [FILES.state]), FILES.env, FILES.initEnv]) {
      await rm(join(ctx.stateDir, file), { force: true })
    }
    ctx.log(
      options.databaseServer
        ? 'Reset InvenTree and the shared database server; every intake dev database was removed.'
        : 'Reset InvenTree; intake dev databases were kept.',
    )
    if (options.restart !== false) await upUnlocked(ctx)
  })
}

async function credentials(ctx) {
  const state = await readState(ctx)
  if (!state?.tokens) throw refuse('inventree_dev_not_ready_run_up')
  ctx.log(
    [
      `URL:           ${ORIGIN}`,
      'Admin user:    admin',
      `Admin password: ${state.admin_password}`,
      `Reader token:  ${state.tokens.reader}`,
      `Writer token:  ${state.tokens.writer}`,
      ...(state.sign_in
        ? [
            '',
            'Signing in to the app:',
            `Owner:         intake-owner / ${state.sign_in.owner_password}`,
            `View only:     intake-limited / ${state.sign_in.limited_password}`,
            `Client ID:     ${state.sign_in.client_id}`,
            `Client secret: ${state.sign_in.client_secret}`,
          ]
        : []),
    ].join('\n'),
  )
}

async function envCommand(ctx) {
  const state = await readState(ctx)
  if (!state?.tokens) throw refuse('inventree_dev_not_ready_run_up')
  ctx.log(`export INVENTREE_URL=${ORIGIN}\nexport INVENTREE_TOKEN=${state.tokens.writer}`)
}

async function status(ctx) {
  const rows = jsonLines(
    (
      await docker(ctx, [
        'ps',
        '-a',
        '--filter',
        `label=com.docker.compose.project=${PROJECT}`,
        '--format',
        'json',
      ])
    ).stdout,
  )
  const ready = async () => ((await readState(ctx))?.tokens ? 'ready' : 'not set up')
  // The containers are listed even when `readState` has just explained that a reset is needed.
  const condition = await ready().catch((error) => {
    if (error.message !== 'inventree_dev_reset_required') throw error
    return 'needs a reset'
  })
  ctx.log(
    [
      `Local InvenTree: ${ORIGIN} (${condition})`,
      ...rows.map((row) => `  ${row.Names}: ${row.Status}`),
    ].join('\n'),
  )
}

module.exports = {
  IMAGE,
  INVENTREE_SERVICES,
  PROXY_IMAGE,
  ORIGIN,
  TOKEN,
  PROJECT,
  FILES,
  InventreeDevError,
  READY_STAMP,
  REDIRECT_URIS,
  bootstrapSha256,
  composeArgs,
  composeSubcommand,
  credentials,
  down,
  ensureState,
  envCommand,
  readState,
  redact,
  reset,
  seedCommand,
  status,
  up,
  withLock,
}
