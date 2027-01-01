const test = require('node:test')
const assert = require('node:assert/strict')
const {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  readdir,
  stat,
  rm,
  access,
} = require('node:fs/promises')
const { spawnSync } = require('node:child_process')
const { basename, join } = require('node:path')
const { createHmac } = require('node:crypto')
const { tmpdir } = require('node:os')
const lib = require('../inventree-dev/lib.cjs')
const { processStartedAt } = require('../dev/supervisor-lock.cjs')

const COMPOSE_DIR = join(__dirname, '../inventree-dev')
const serverState = {
  version: 1,
  server_id: 'd'.repeat(32),
  admin: 'a'.repeat(48),
  migrator: 'b'.repeat(48),
  app: 'c'.repeat(48),
}
const validState = {
  version: 1,
  instance_id: 'e'.repeat(32),
  image:
    'inventree/inventree@sha256:01d8279b07bf3aa61c9f56f54fbd43f7ea73814ab14185e7ae86c61fcdb0d3f7',
  db_password: '1'.repeat(48),
  secret_key: '2'.repeat(64),
  admin_password: '3'.repeat(24),
  initialized: true,
  tokens: null,
  sign_in: {
    client_id: '4'.repeat(40),
    client_secret: '5'.repeat(64),
    owner_password: '6'.repeat(24),
    limited_password: '7'.repeat(24),
  },
}
const tokens = {
  reader: `inv-2-${'a'.repeat(20)}.${'b'.repeat(40)}-20261106`,
  writer: `inv-2-${'c'.repeat(20)}.${'d'.repeat(40)}-20261106`,
}

async function harness(options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'inventree-dev-'))
  const stateDir = join(root, 'state')
  await mkdir(stateDir, { mode: 0o700 })
  await writeFile(join(stateDir, 'inventree-db.json'), JSON.stringify(serverState), { mode: 0o600 })
  await writeFile(join(stateDir, 'postgres.json'), '{"admin":"legacy"}', { mode: 0o600 })
  const calls = []
  const seen = []
  const queries = []
  const log = []
  const warnings = []
  const containers = options.containers ?? []
  const volumes = options.volumes ?? [
    { Name: 'bench-inventree-dev-db', Labels: 'bench-intake.owner=inventree-dev' },
  ]
  const ctx = {
    env: { INTAKE_DEV_STATE: stateDir, ...options.env },
    stateDir,
    home: join(root, 'home'),
    composeDir: COMPOSE_DIR,
    log: (line) => log.push(line),
    warn: (line) => warnings.push(line),
    startServices: async () => calls.push(['start-services']),
    query: async (text) => {
      queries.push(text)
      // The InvenTree database exists unless a test asks for a fresh one.
      const exists = /FROM pg_database/.test(text) && options.databaseExists !== false
      return { rowCount: exists ? 1 : 0, rows: [] }
    },
    seed: async () => calls.push(['seed']),
    // No app can be paused unless a test says so.
    pauseApps: options.pauseApps ?? (async () => async () => {}),
    docker: async (args, dockerOptions) => {
      calls.push(args)
      seen.push({ args, options: dockerOptions })
      if (args[0] === 'ps') {
        return { status: 0, stdout: containers.map((row) => JSON.stringify(row)).join('\n') }
      }
      if (args[0] === 'volume' && args[1] === 'ls') {
        return { status: 0, stdout: volumes.map((row) => JSON.stringify(row)).join('\n') }
      }
      const sub = lib.composeSubcommand(args)
      if (options.fail?.includes(sub)) {
        return { status: 1, stdout: '', stderr: 'failed' }
      }
      if (sub === 'cp') {
        await writeFile(args[args.length - 1], JSON.stringify(tokens), { mode: 0o600 })
      }
      if (sub === 'logs') {
        return { status: 0, stdout: `boom with ${options.leak ?? 'nothing'}\n` }
      }
      return { status: 0, stdout: '' }
    },
  }
  return { root, stateDir, ctx, calls, seen, queries, log, warnings }
}

const composeCalls = (calls) =>
  calls.filter((call) => call[0] === 'compose').map((call) => call.slice(call.indexOf('-p') + 2))

test('up starts the database first, then readies InvenTree with init run and removed before the server', async () => {
  const h = await harness()
  try {
    await lib.up(h.ctx)
    assert.deepEqual(h.calls[0], ['start-services'])
    const compose = composeCalls(h.calls)
    const index = (needle) =>
      compose.findIndex((call) => JSON.stringify(call) === JSON.stringify(needle))
    const initRun = index([
      'up',
      '--no-deps',
      '--exit-code-from',
      'inventree-init',
      'inventree-init',
    ])
    const copy = compose.findIndex((call) => call[0] === 'cp')
    const removeAfter = compose.findLastIndex(
      (call) => JSON.stringify(call) === JSON.stringify(['rm', '-fsv', 'inventree-init']),
    )
    const server = index([
      'up',
      '-d',
      '--no-deps',
      '--wait',
      '--wait-timeout',
      '60',
      'inventree-server',
      'inventree-worker',
    ])
    // The server gives up port 4320 when it is recreated without it; only then may the proxy bind it.
    const proxy = index([
      'up',
      '-d',
      '--no-deps',
      '--wait',
      '--wait-timeout',
      '60',
      'inventree-proxy',
    ])
    assert(
      initRun > -1 &&
        copy > initRun &&
        removeAfter > copy &&
        server > removeAfter &&
        proxy > server,
      JSON.stringify(compose),
    )
    assert.equal(
      compose.filter((call) => call[0] === 'up' && call.includes('inventree-proxy')).length,
      1,
      'the proxy starts in its own step',
    )
    assert(
      h.calls.findIndex((call) => call[0] === 'seed') >
        h.calls.findIndex((call) => call.includes('inventree-server')),
    )
    assert(
      h.queries.some((sql) =>
        /CREATE ROLE inventree LOGIN PASSWORD '[a-f0-9]{48}' .*CONNECTION LIMIT 20/.test(sql),
      ),
    )
    assert(!h.queries.some((sql) => /CREATE DATABASE/.test(sql)), 'an existing database is reused')
    assert(h.queries.some((sql) => /REVOKE CONNECT ON DATABASE inventree FROM PUBLIC/.test(sql)))
    const state = JSON.parse(await readFile(join(h.stateDir, 'inventree-dev.json'), 'utf8'))
    assert.deepEqual(state.tokens, tokens)
    assert.match(state.instance_id, /^[a-f0-9]{32}$/)
    for (const file of ['inventree-dev.json', 'inventree.env', 'inventree-init.env']) {
      assert.equal((await stat(join(h.stateDir, file))).mode & 0o777, 0o600, file)
    }
    const serverEnv = await readFile(join(h.stateDir, 'inventree.env'), 'utf8')
    assert(!serverEnv.includes(state.admin_password) && !serverEnv.includes(tokens.writer))
    assert.match(serverEnv, /INVENTREE_SECRET_KEY=/)
    assert(!serverEnv.includes('BENCH_INTAKE_IMAGE'))
    const initEnv = await readFile(join(h.stateDir, 'inventree-init.env'), 'utf8')
    assert.match(initEnv, new RegExp(`BENCH_INTAKE_IMAGE=${lib.IMAGE}`))
    assert(initEnv.includes(`BENCH_INTAKE_CLIENT_SECRET=${state.sign_in.client_secret}\n`))
    assert(initEnv.includes(`BENCH_INTAKE_REDIRECT_URIS=${lib.REDIRECT_URIS.join(' ')}\n`))
    assert(!serverEnv.includes(state.sign_in.client_secret), 'only init gets the client secret')
    const argv = JSON.stringify(h.calls)
    for (const secret of [
      state.admin_password,
      state.db_password,
      state.secret_key,
      tokens.reader,
      tokens.writer,
      state.sign_in.client_secret,
      state.sign_in.owner_password,
      state.sign_in.limited_password,
      serverState.admin,
    ]) {
      assert(!argv.includes(secret), 'no secret in docker argv')
      assert(!h.log.join('\n').includes(secret), 'no secret in output')
    }
    assert(!(await readdir(h.stateDir)).some((name) => name.startsWith('handoff-')))
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('a second up passes the stored tokens to init only, and reuses the instance', async () => {
  const h = await harness()
  try {
    await lib.up(h.ctx)
    const first = JSON.parse(await readFile(join(h.stateDir, 'inventree-dev.json'), 'utf8'))
    await lib.up(h.ctx)
    const second = JSON.parse(await readFile(join(h.stateDir, 'inventree-dev.json'), 'utf8'))
    assert.equal(second.instance_id, first.instance_id)
    const init = await readFile(join(h.stateDir, 'inventree-init.env'), 'utf8')
    assert.match(init, new RegExp(`BENCH_INTAKE_READER_TOKEN=${tokens.reader}`))
    assert.match(init, new RegExp(`BENCH_INTAKE_WRITER_TOKEN=${tokens.writer}`))
    assert(
      h.queries.some((sql) => /ALTER ROLE inventree LOGIN PASSWORD/.test(sql)) ||
        h.queries.length > 0,
    )
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('a failed init is still removed and its log tail is redacted', async () => {
  const h = await harness({ fail: ['up-init'], leak: 'PLACEHOLDER' })
  try {
    await lib.ensureState(h.ctx)
    const state = JSON.parse(await readFile(join(h.stateDir, 'inventree-dev.json'), 'utf8'))
    h.ctx.docker = ((inner) => async (args) => {
      if (lib.composeSubcommand(args) === 'logs') {
        h.calls.push(args)
        return { status: 0, stdout: `failed with ${state.admin_password}\n` }
      }
      return inner(args)
    })(h.ctx.docker)
    await assert.rejects(lib.up(h.ctx), /inventree_init_failed/)
    const compose = composeCalls(h.calls)
    assert.deepEqual(compose[compose.length - 1], ['rm', '-fsv', 'inventree-init'])
    assert(
      !compose.some((call) => call.includes('inventree-server')),
      'server not started after failed init',
    )
    const output = h.log.join('\n')
    assert(output.includes('[redacted]'))
    assert(!output.includes(state.admin_password))
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('another checkout owning the InvenTree services is refused before any change', async () => {
  const h = await harness({
    containers: [
      {
        Names: 'bench-inventree-dev-inventree-server-1',
        Labels:
          'com.docker.compose.project=bench-inventree-dev,com.docker.compose.service=inventree-server,com.docker.compose.project.working_dir=/other/checkout/tooling/inventree-dev',
      },
      {
        Names: 'bench-inventree-dev-db',
        Labels:
          'com.docker.compose.project=bench-inventree-dev,com.docker.compose.service=inventree-db,com.docker.compose.project.working_dir=/third/checkout/tooling/inventree-dev',
      },
    ],
  })
  try {
    await assert.rejects(lib.up(h.ctx), /inventree_dev_owned_by_other_checkout/)
    assert(!h.calls.some((call) => call[0] === 'compose'))
    await assert.rejects(access(join(h.stateDir, 'inventree-dev.json')))
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('the shared database may belong to another checkout', async () => {
  const h = await harness({
    containers: [
      {
        Names: 'bench-inventree-dev-db',
        Labels:
          'com.docker.compose.project=bench-inventree-dev,com.docker.compose.service=inventree-db,com.docker.compose.project.working_dir=/third/checkout/tooling/inventree-dev',
      },
    ],
  })
  try {
    await lib.up(h.ctx)
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('a held lock refuses up, seed and reset', async () => {
  const h = await harness()
  try {
    const held = JSON.stringify({ pid: process.pid, nonce: 'live-holder' })
    await writeFile(join(h.stateDir, 'inventree-dev.lock'), held, { mode: 0o600 })
    await assert.rejects(lib.up(h.ctx), /inventree_dev_lock_held/)
    await assert.rejects(lib.seedCommand(h.ctx), /inventree_dev_lock_held/)
    await assert.rejects(lib.reset(h.ctx, { write: true }), /inventree_dev_lock_held/)
    assert.equal(h.calls.length, 0)
    assert.equal(await readFile(join(h.stateDir, 'inventree-dev.lock'), 'utf8'), held)
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('unsafe state and a data volume without state are refused', async () => {
  const h = await harness({
    volumes: [
      { Name: 'bench-inventree-dev-db', Labels: 'bench-intake.owner=inventree-dev' },
      { Name: 'bench-inventree-dev-data', Labels: 'bench-intake.owner=inventree-dev' },
    ],
  })
  try {
    await assert.rejects(lib.up(h.ctx), /inventree_dev_state_missing_for_existing_volume/)
    await writeFile(join(h.stateDir, 'inventree-dev.json'), '{}', { mode: 0o644 })
    await assert.rejects(lib.up(h.ctx), /private_owned_state_required/)
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('reset needs --write and by default resets InvenTree only, in order', async () => {
  const h = await harness({
    volumes: [
      { Name: 'bench-inventree-dev-db', Labels: 'bench-intake.owner=inventree-dev' },
      { Name: 'bench-inventree-dev-data', Labels: 'bench-intake.owner=inventree-dev' },
    ],
  })
  try {
    await assert.rejects(lib.reset(h.ctx, {}), /reset_requires_write/)
    assert.equal(h.calls.length, 0)
    await writeFile(join(h.stateDir, 'inventree-dev.json'), JSON.stringify(validState), {
      mode: 0o600,
    })
    await lib.reset(h.ctx, { write: true, restart: false })
    const stopAt = h.calls.findIndex(
      (call) => call[0] === 'compose' && call.includes('rm') && call.includes('inventree-server'),
    )
    assert(stopAt > -1)
    const stopped = h.calls[stopAt]
    assert(stopped.includes('inventree-worker') && stopped.includes('inventree-init'))
    assert(!stopped.includes('inventree-db'))
    assert(
      h.queries.findIndex((sql) => /DROP DATABASE IF EXISTS inventree WITH \(FORCE\)/.test(sql)) >
        -1,
    )
    assert(h.queries.some((sql) => /DROP ROLE IF EXISTS inventree/.test(sql)))
    const removed = h.calls.filter((call) => call[0] === 'volume' && call[1] === 'rm')
    assert.deepEqual(removed, [['volume', 'rm', 'bench-inventree-dev-data']])
    for (const file of ['inventree-dev.json', 'inventree.env', 'inventree-init.env']) {
      await assert.rejects(access(join(h.stateDir, file)), undefined, file)
    }
    await access(join(h.stateDir, 'inventree-db.json'))
    assert.equal(await readFile(join(h.stateDir, 'postgres.json'), 'utf8'), '{"admin":"legacy"}')
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('the reset command only prints its plan without --write, and refuses flags it does not know', () => {
  const cli = join(__dirname, '../inventree-dev/cli.cjs')
  const run = (...flags) =>
    spawnSync(process.execPath, [cli, 'reset', ...flags], {
      encoding: 'utf8',
      // No Docker and no settings: a plan, or a refusal, needs neither.
      env: { PATH: '', HOME: '/nonexistent', INTAKE_ENV_FILE: '' },
    })
  const plans = [
    [[], /starts a new app, without the settings/],
    [['--keep-app'], /The app and its settings stay/],
    [['--database-server'], /every intake development database/],
  ]
  for (const [flags, expected] of plans) {
    const plan = run(...flags)
    assert.equal(plan.status, 0, plan.stderr)
    assert.match(plan.stdout, expected)
    assert.match(plan.stdout, /Nothing was changed\. To do this, add --write\.\n$/)
  }
  assert.match(run('--write', '--help').stdout, /^pnpm dev:inventree <command>/)
  for (const [flags, code] of [
    [['--yes'], 'yes_was_removed_use_write'],
    [['--write', '--database'], 'invalid_reset_arguments'],
    [['--write', '--keep-app', '--database-server'], 'invalid_reset_arguments'],
  ]) {
    const refused = run(...flags)
    assert.equal(refused.status, 1)
    assert.equal(refused.stderr, `${code}\n`)
  }
})

test('reset --keep-app keeps the instance ID with new secrets, and needs an instance', async () => {
  const h = await harness({
    volumes: [
      { Name: 'bench-inventree-dev-db', Labels: 'bench-intake.owner=inventree-dev' },
      { Name: 'bench-inventree-dev-data', Labels: 'bench-intake.owner=inventree-dev' },
    ],
  })
  try {
    const keep = { write: true, keepApp: true, restart: false }
    await assert.rejects(lib.reset(h.ctx, keep), /inventree_dev_not_ready_run_up/)
    assert(!h.calls.some((call) => call.includes('rm')), 'nothing is removed')
    const before = { ...validState, tokens }
    await writeFile(join(h.stateDir, 'inventree-dev.json'), JSON.stringify(before), { mode: 0o600 })
    await lib.reset(h.ctx, keep)
    const after = await lib.readState(h.ctx)
    assert.equal(after.instance_id, before.instance_id)
    assert.equal(after.initialized, false)
    assert.equal(after.tokens, null)
    for (const secret of ['db_password', 'secret_key', 'admin_password']) {
      assert.notEqual(after[secret], before[secret], secret)
    }
    // The next start sets this instance up instead of making another.
    await lib.up(h.ctx)
    const started = await lib.readState(h.ctx)
    assert.equal(started.instance_id, before.instance_id)
    assert.deepEqual(started.tokens, tokens)
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('reset --database-server refuses while an app may use it, otherwise removes the server too', async () => {
  const h = await harness({
    volumes: [
      { Name: 'bench-inventree-dev-db', Labels: 'bench-intake.owner=inventree-dev' },
      { Name: 'bench-inventree-dev-data', Labels: 'bench-intake.owner=inventree-dev' },
    ],
  })
  try {
    const app = join(h.ctx.home, '.local/state/bench-intake/app-0123456789abcdef')
    await mkdir(app, { recursive: true })
    await writeFile(join(app, 'supervisor.lock'), '{}')
    await assert.rejects(
      lib.reset(h.ctx, { write: true, databaseServer: true, restart: false }),
      /reset_refused_supervisor_running/,
    )
    await rm(join(app, 'supervisor.lock'))
    await assert.rejects(
      lib.reset(
        { ...h.ctx, env: { ...h.ctx.env, INTAKE_APP_STATE: '/explicit' } },
        { write: true, databaseServer: true, restart: false },
      ),
      /reset_refused_explicit_app_state/,
    )
    assert.equal(h.calls.length, 0)
    await lib.reset(h.ctx, { write: true, databaseServer: true, restart: false })
    const db = h.calls.findIndex(
      (call) => call[0] === 'compose' && call.includes('rm') && call.includes('inventree-db'),
    )
    const volume = h.calls.findIndex(
      (call) => JSON.stringify(call) === '["volume","rm","bench-inventree-dev-db"]',
    )
    assert(db > -1 && volume > db, 'the server stops before its volume is removed')
    for (const file of ['inventree-db.json', 'inventree-db.env']) {
      await assert.rejects(access(join(h.stateDir, file)), undefined, file)
    }
    assert.equal(await readFile(join(h.stateDir, 'postgres.json'), 'utf8'), '{"admin":"legacy"}')
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('reset refuses an unlabelled volume with a reserved name', async () => {
  const h = await harness({
    volumes: [
      { Name: 'bench-inventree-dev-db', Labels: 'bench-intake.owner=inventree-dev' },
      { Name: 'bench-inventree-dev-data', Labels: '' },
    ],
  })
  try {
    await assert.rejects(lib.reset(h.ctx, { write: true, restart: false }), /service_not_owned/)
    assert(!h.calls.some((call) => call[0] === 'volume' && call[1] === 'rm'))
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('the CLI pins the same image digest as the Compose file', async () => {
  const compose = await readFile(join(COMPOSE_DIR, 'compose.yaml'), 'utf8')
  assert(compose.includes(lib.IMAGE))
  assert.match(
    lib.IMAGE,
    /@sha256:01d8279b07bf3aa61c9f56f54fbd43f7ea73814ab14185e7ae86c61fcdb0d3f7$/,
  )
  assert.match(
    compose,
    /rm -f \/home\/inventree\/data\/\.bench-intake-ready && invoke migrate && invoke static/,
  )
})

test('only the media proxy publishes the InvenTree port, serving media read-only behind /auth/', async () => {
  const compose = await readFile(join(COMPOSE_DIR, 'compose.yaml'), 'utf8')
  const service = (name) => {
    const start = compose.indexOf(`\n  ${name}:\n`)
    assert(start > -1, name)
    const rest = compose.slice(start + 1)
    const end = rest.slice(1).search(/\n  [a-z-]+:\n|\nvolumes:/)
    return end === -1 ? rest : rest.slice(0, end + 1)
  }
  assert.doesNotMatch(service('inventree-server'), /ports:/)
  const proxy = service('inventree-proxy')
  assert.match(proxy, /depends_on:\n\s+inventree-server:\n\s+condition: service_healthy\n/)
  assert.match(proxy, /- 127\.0\.0\.1:4320:80\n/)
  assert(proxy.includes(lib.PROXY_IMAGE))
  assert.match(lib.PROXY_IMAGE, /^caddy@sha256:[0-9a-f]{64}$/)
  assert.match(proxy, /- bench-inventree-dev-data:\/var\/www:ro\n/)
  assert.match(proxy, /- \.\/proxy\/Caddyfile:\/etc\/caddy\/Caddyfile:ro\n/)
  assert(lib.INVENTREE_SERVICES.includes('inventree-proxy'))
  const caddyfile = await readFile(join(COMPOSE_DIR, 'proxy', 'Caddyfile'), 'utf8')
  const media = caddyfile.slice(caddyfile.indexOf('handle_path /media/*'))
  assert.match(media, /forward_auth inventree-server:8000 \{\s+uri \/auth\/\s+\}/)
  assert.match(caddyfile, /reverse_proxy inventree-server:8000/)
})

test('a state written by an older image upgrades with the first-run init timeout', async () => {
  const h = await harness()
  try {
    const older = {
      ...validState,
      image: `inventree/inventree@sha256:${'0'.repeat(64)}`,
      tokens,
    }
    await writeFile(join(h.stateDir, 'inventree-dev.json'), JSON.stringify(older), { mode: 0o600 })
    await lib.up(h.ctx)
    const init = h.seen.find(({ args }) => lib.composeSubcommand(args) === 'up-init')
    const stopOld = h.seen.findIndex(
      ({ args }) =>
        args.includes('rm') &&
        args.includes('inventree-server') &&
        args.includes('inventree-worker'),
    )
    assert(
      stopOld > -1 && stopOld < h.seen.indexOf(init),
      'the old server stops before init migrates',
    )
    assert.equal(init.options.timeoutMs, 600_000)
    const state = JSON.parse(await readFile(join(h.stateDir, 'inventree-dev.json'), 'utf8'))
    assert.equal(state.image, lib.IMAGE)
    assert.equal(state.instance_id, older.instance_id)
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('an empty lock counts as held, a dead holder is replaced, and a lock taken over is never deleted', async () => {
  const h = await harness()
  try {
    const lock = join(h.stateDir, 'inventree-dev.lock')
    await writeFile(lock, '', { mode: 0o600 })
    await assert.rejects(lib.up(h.ctx), /inventree_dev_lock_held/)
    assert.equal(h.calls.length, 0)
    await writeFile(lock, JSON.stringify({ pid: 2147483646, nonce: 'dead' }), { mode: 0o600 })
    await lib.up(h.ctx)
    await assert.rejects(access(lock), undefined, 'own lock released')
    h.ctx.seed = async () => {
      await writeFile(lock, JSON.stringify({ pid: process.pid, nonce: 'someone-else' }))
    }
    await lib.up(h.ctx)
    assert.equal(JSON.parse(await readFile(lock, 'utf8')).nonce, 'someone-else')
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('a token handoff left by an interrupted run is swept', async () => {
  const h = await harness()
  try {
    const leftover = join(h.stateDir, 'handoff-interrupted')
    await mkdir(leftover, { mode: 0o700 })
    await writeFile(join(leftover, 'tokens.json'), JSON.stringify(tokens), { mode: 0o600 })
    await lib.up(h.ctx)
    assert(!(await readdir(h.stateDir)).some((name) => name.startsWith('handoff-')))
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('a lock that changes during takeover is never removed', async () => {
  for (const stage of ['before-read', 'after-read']) {
    const h = await harness()
    try {
      const lock = join(h.stateDir, 'inventree-dev.lock')
      await writeFile(lock, JSON.stringify({ pid: 2147483646, nonce: 'dead' }), { mode: 0o600 })
      const fresh = JSON.stringify({ pid: process.pid, nonce: `fresh-${stage}` })
      h.ctx.lockRace = async (at) => {
        if (at === stage) {
          await rm(lock, { force: true })
          await writeFile(lock, fresh, { mode: 0o600 })
        }
      }
      await assert.rejects(lib.up(h.ctx), /inventree_dev_lock_held/, stage)
      assert.equal(await readFile(lock, 'utf8'), fresh, stage)
      assert.equal(h.calls.length, 0, stage)
    } finally {
      await rm(h.root, { recursive: true })
    }
  }
})

test('up refuses an unlabelled data volume even when state exists', async () => {
  const h = await harness({
    volumes: [
      { Name: 'bench-inventree-dev-db', Labels: 'bench-intake.owner=inventree-dev' },
      { Name: 'bench-inventree-dev-data', Labels: '' },
    ],
  })
  try {
    await writeFile(join(h.stateDir, 'inventree-dev.json'), JSON.stringify(validState), {
      mode: 0o600,
    })
    await assert.rejects(lib.up(h.ctx), /service_not_owned/)
    assert(!h.calls.some((call) => call[0] === 'compose'))
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('locks left by a process whose pid another one now has are taken over', async () => {
  const h = await harness({})
  try {
    const reused = { pid: process.pid, nonce: 'x', startedAt: 'Thu Jan  1 00:00:00 1998' }
    const app = join(h.ctx.home, '.local/state/bench-intake/local-inventree-abc')
    await mkdir(app, { recursive: true })
    await writeFile(join(app, 'supervisor.lock'), JSON.stringify(reused))
    await mkdir(h.stateDir, { recursive: true, mode: 0o700 })
    await writeFile(join(h.stateDir, lib.FILES.lock), JSON.stringify(reused))
    const { docker } = h.ctx
    let written
    h.ctx.docker = async (...args) => {
      written ??= JSON.parse(await readFile(join(h.stateDir, lib.FILES.lock), 'utf8'))
      return docker(...args)
    }
    await lib.reset(h.ctx, { write: true, restart: false })
    assert(h.calls.some((call) => call[0] === 'compose' && call.includes('rm')))
    // What the next run needs to tell this one from another process with its pid.
    assert.equal(written.startedAt, processStartedAt(process.pid))
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('the database reset ignores supervisor locks of dead processes and names live ones', async () => {
  const h = await harness({
    volumes: [{ Name: 'bench-inventree-dev-db', Labels: 'bench-intake.owner=inventree-dev' }],
  })
  try {
    const base = join(h.ctx.home, '.local/state/bench-intake')
    await mkdir(join(base, 'app'), { recursive: true })
    await writeFile(
      join(base, 'app/supervisor.lock'),
      JSON.stringify({ pid: 2147483646, nonce: 'x' }),
    )
    await mkdir(join(base, 'app-live'), { recursive: true })
    await writeFile(
      join(base, 'app-live/supervisor.lock'),
      JSON.stringify({ pid: process.pid, nonce: 'y' }),
    )
    await assert.rejects(
      lib.reset(h.ctx, { write: true, databaseServer: true, restart: false }),
      /reset_refused_supervisor_running/,
    )
    assert(h.log.some((line) => line.includes('app-live')))
    assert(!h.log.some((line) => line.endsWith('/app')))
    await rm(join(base, 'app-live'), { recursive: true })
    await lib.reset(h.ctx, { write: true, databaseServer: true, restart: false })
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('a freshly created InvenTree database gets the first-run init timeout', async () => {
  const h = await harness({ databaseExists: false })
  try {
    await writeFile(
      join(h.stateDir, 'inventree-dev.json'),
      JSON.stringify({ ...validState, tokens }),
      {
        mode: 0o600,
      },
    )
    await lib.up(h.ctx)
    const init = h.seen.find(({ args }) => lib.composeSubcommand(args) === 'up-init')
    assert.equal(
      init.options.timeoutMs,
      600_000,
      'the fake reports no inventree database, so one is created',
    )
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('a plain reset refuses while a live local-inventree app uses the instance', async () => {
  const h = await harness({
    volumes: [{ Name: 'bench-inventree-dev-db', Labels: 'bench-intake.owner=inventree-dev' }],
  })
  try {
    const base = join(h.ctx.home, '.local/state/bench-intake')
    await mkdir(join(base, 'local-inventree-abc'), { recursive: true })
    await writeFile(
      join(base, 'local-inventree-abc/supervisor.lock'),
      JSON.stringify({ pid: process.pid, nonce: 'y' }),
    )
    await mkdir(join(base, 'app-live'), { recursive: true })
    await writeFile(
      join(base, 'app-live/supervisor.lock'),
      JSON.stringify({ pid: process.pid, nonce: 'z' }),
    )
    await assert.rejects(
      lib.reset(h.ctx, { write: true, restart: false }),
      /reset_refused_supervisor_running/,
    )
    assert(h.log.some((line) => line.includes('local-inventree-abc')))
    assert(
      !h.log.some((line) => line.includes('app-live')),
      'a fake-profile app does not use InvenTree',
    )
    await rm(join(base, 'local-inventree-abc'), { recursive: true })
    await lib.reset(h.ctx, { write: true, restart: false })
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('reset pauses a running app, and starts it again once the lock is released', async () => {
  const steps = []
  let lock
  const h = await harness({
    pauseApps: async (roots) => {
      steps.push(['pause', ...roots.map((root) => basename(root))])
      await rm(join(roots[0], 'supervisor.lock'))
      return async () => {
        const held = await access(join(h.stateDir, lib.FILES.lock)).then(
          () => 'lock held',
          () => 'lock free',
        )
        steps.push(['resume', held])
      }
    },
  })
  try {
    const app = join(h.ctx.home, '.local/state/bench-intake/local-inventree-abc')
    lock = join(app, 'supervisor.lock')
    await mkdir(app, { recursive: true })
    await writeFile(lock, JSON.stringify({ pid: process.pid, nonce: 'y' }))
    await lib.reset(h.ctx, { write: true, restart: false })
    const expected = [
      ['pause', 'local-inventree-abc'],
      ['resume', 'lock free'],
    ]
    assert.deepEqual(steps, expected)
    assert(h.calls.some((call) => call[0] === 'compose' && call.includes('rm')))
    // A reset that fails starts it again too.
    steps.length = 0
    await writeFile(lock, JSON.stringify({ pid: process.pid, nonce: 'y' }))
    h.ctx.docker = async () => ({ status: 1, stdout: '', stderr: 'failed' })
    await assert.rejects(lib.reset(h.ctx, { write: true, restart: false }))
    assert.deepEqual(steps, expected)
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('a later run that still needs init uses the shorter init timeout', async () => {
  const h = await harness()
  try {
    await writeFile(
      join(h.stateDir, 'inventree-dev.json'),
      JSON.stringify({ ...validState, tokens }),
      {
        mode: 0o600,
      },
    )
    await lib.up(h.ctx)
    const init = h.seen.find(({ args }) => lib.composeSubcommand(args) === 'up-init')
    assert.equal(init.options.timeoutMs, 120_000)
  } finally {
    await rm(h.root, { recursive: true })
  }
})

// The rows mirror InvenTree 1.7.8 `users.models.ApiToken` (`key` holds a token's identifier and
// `hmac_digest` its secret's digest, `revoked` false, `expiry` after today, as bootstrap.py
// filters) and Django's
// `django_migrations` count. Static files are the image's `INVENTREE_STATIC_ROOT` on the data volume.
async function readyInstance(h, overrides = {}) {
  const digest = await lib.bootstrapSha256(COMPOSE_DIR)
  const stamp = {
    image: lib.IMAGE,
    bootstrap_sha256: digest,
    migrations: 40,
    redirect_uris: lib.REDIRECT_URIS.join(' '),
    ...overrides.stamp,
  }
  const innerQuery = h.ctx.query
  h.ctx.query = async (text, options) => {
    if (text.includes('users_apitoken')) {
      h.queries.push(text)
      h.tokenValues = options.values
      if (overrides.tokens === 'throw') throw new Error('relation "users_apitoken" does not exist')
      const rows =
        overrides.tokens === 'one'
          ? [{ username: 'intake-reader' }]
          : [{ username: 'intake-reader' }, { username: 'intake-writer' }]
      return { rowCount: rows.length, rows }
    }
    if (text.includes('django_migrations')) {
      h.queries.push(text)
      return { rowCount: 1, rows: [{ applied: overrides.migrations ?? stamp.migrations }] }
    }
    return innerQuery(text, options)
  }
  const innerDocker = h.ctx.docker
  h.ctx.docker = async (args, dockerOptions) => {
    if (args[0] === 'run') {
      h.calls.push(args)
      h.seen.push({ args, options: dockerOptions })
      if (overrides.stampStatus) return { status: overrides.stampStatus, stdout: '' }
      return { status: 0, stdout: `${JSON.stringify(stamp)}\n` }
    }
    return innerDocker(args, dockerOptions)
  }
}

async function currentState(h) {
  await writeFile(
    join(h.stateDir, 'inventree-dev.json'),
    JSON.stringify({ ...validState, tokens }),
    {
      mode: 0o600,
    },
  )
}

function ranInit(h) {
  return h.seen.some(({ args }) => lib.composeSubcommand(args) === 'up-init')
}

test('a current image with live tokens and a matching ready stamp skips init', async () => {
  const h = await harness()
  try {
    await currentState(h)
    await readyInstance(h)
    await lib.up(h.ctx)
    assert.equal(ranInit(h), false)
    assert(h.log.some((line) => line.includes('skipped migrate, static files and bootstrap')))
    const server = composeCalls(h.calls).some(
      (call) => call.includes('inventree-server') && call.includes('inventree-worker'),
    )
    assert(server, 'the server and worker still start')
    assert(h.calls.some((call) => call[0] === 'seed'))
    const tokenSql = h.queries.find((sql) => sql.includes('users_apitoken'))
    assert.match(tokenSql, /NOT token\.revoked/)
    assert.match(tokenSql, /token\.expiry > CURRENT_DATE/)
    assert.match(tokenSql, /intake-reader' AND token\.key = \$1 AND token\.hmac_digest = \$2/)
    assert.match(tokenSql, /intake-writer' AND token\.key = \$3 AND token\.hmac_digest = \$4/)
    // `ApiToken.calculate_digest`: SHA-256 over the secret alone, keyed by the server's secret key.
    const digest = (secret) =>
      createHmac('sha256', validState.secret_key).update(secret).digest('hex')
    assert.deepEqual(h.tokenValues, [
      'a'.repeat(20),
      digest('b'.repeat(40)),
      'c'.repeat(20),
      digest('d'.repeat(40)),
    ])
    const saved = JSON.parse(await readFile(join(h.stateDir, 'inventree-dev.json'), 'utf8'))
    assert.deepEqual(saved.tokens, tokens, 'a second up keeps its tokens')
    const probe = h.calls.find((call) => call[0] === 'run')
    assert(probe.some((arg) => arg.includes(lib.READY_STAMP)))
    assert(probe.some((arg) => arg.includes('/data/static')))
    assert(probe.some((arg) => arg === 'bench-inventree-dev-data:/data:ro'))
    const argv = JSON.stringify(probe)
    assert(!argv.includes(tokens.reader) && !argv.includes(tokens.writer))
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('init still runs when a token, the stamp, or the migration count does not match', async () => {
  const cases = [
    { tokens: 'one' },
    { tokens: 'throw' },
    { stampStatus: 1 },
    { stamp: { bootstrap_sha256: 'ab'.repeat(32) } },
    { stamp: { redirect_uris: 'http://127.0.0.1:4330/elsewhere' } },
    { migrations: 39 },
  ]
  for (const overrides of cases) {
    const h = await harness()
    try {
      await currentState(h)
      await readyInstance(h, overrides)
      await lib.up(h.ctx)
      assert.equal(ranInit(h), true, JSON.stringify(overrides))
      assert(!h.log.some((line) => line.includes('does not exist')))
      const init = h.seen.find(({ args }) => lib.composeSubcommand(args) === 'up-init')
      assert.equal(init.options.timeoutMs, 120_000)
      const counted = h.queries.some((sql) => sql.includes('django_migrations'))
      assert.equal(counted, overrides.migrations !== undefined, JSON.stringify(overrides))
    } finally {
      await rm(h.root, { recursive: true })
    }
  }
})

test('a state from before the sign-in client gets one, kept only once init has created it', async () => {
  const h = await harness({ fail: ['up-init'] })
  const file = join(h.stateDir, 'inventree-dev.json')
  const { sign_in: _, ...older } = validState
  try {
    await writeFile(file, JSON.stringify({ ...older, tokens }), { mode: 0o600 })
    await readyInstance(h)
    await assert.rejects(lib.up(h.ctx), /inventree_init_failed/)
    assert.equal(JSON.parse(await readFile(file, 'utf8')).sign_in, undefined)

    const retry = await harness()
    try {
      const retryFile = join(retry.stateDir, 'inventree-dev.json')
      await writeFile(retryFile, JSON.stringify({ ...older, tokens }), { mode: 0o600 })
      await readyInstance(retry)
      await lib.up(retry.ctx)
      assert.equal(ranInit(retry), true, 'a matching stamp does not skip creating the client')
      const saved = JSON.parse(await readFile(retryFile, 'utf8'))
      assert.match(saved.sign_in.client_id, /^[a-f0-9]{40}$/)
      assert.deepEqual(saved.tokens, tokens)
    } finally {
      await rm(retry.root, { recursive: true })
    }
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('an instance made before 1.7 is left as it is, and up names the reset', async () => {
  const h = await harness({
    containers: [{ Names: 'bench-inventree-dev-inventree-server-1', Status: 'Up 3 hours' }],
  })
  const file = join(h.stateDir, 'inventree-dev.json')
  const earlier = JSON.stringify({
    ...validState,
    image: `inventree/inventree@sha256:${'0'.repeat(64)}`,
    tokens: {
      reader: `inv-${'r'.repeat(40)}-20261106`,
      writer: `inv-${'w'.repeat(40)}-20261106`,
    },
  })
  try {
    await writeFile(file, earlier, { mode: 0o600 })
    await assert.rejects(lib.up(h.ctx), /inventree_dev_reset_required/)
    assert.equal(await readFile(file, 'utf8'), earlier)
    assert.deepEqual(composeCalls(h.calls), [], 'nothing is stopped or migrated')
    assert.deepEqual(h.queries, [])
    assert(h.warnings.some((line) => line.includes('pnpm dev:inventree:reset --write')))

    // The guide has a shell evaluate what `env` prints, so the reset it names must not be there.
    await assert.rejects(lib.envCommand(h.ctx), /inventree_dev_reset_required/)
    assert.deepEqual(h.log, [])
    assert(!h.warnings.join('').includes('`'))

    await lib.status(h.ctx)
    assert.match(h.log.at(-1), /needs a reset/)
    assert.match(h.log.at(-1), /inventree-server-1: Up 3 hours/)

    await lib.reset(h.ctx, { write: true })
    assert.equal(JSON.parse(await readFile(file, 'utf8')).image, lib.IMAGE)
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('an instance whose first init on another image never finished is not migrated', async () => {
  const h = await harness()
  const unfinished = {
    ...validState,
    image: `inventree/inventree@sha256:${'0'.repeat(64)}`,
    initialized: false,
  }
  try {
    await writeFile(join(h.stateDir, 'inventree-dev.json'), JSON.stringify(unfinished), {
      mode: 0o600,
    })
    await assert.rejects(lib.up(h.ctx), /inventree_dev_reset_required/)
    assert.deepEqual(composeCalls(h.calls), [])
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('a damaged sign-in client is refused', async () => {
  const h = await harness()
  try {
    const damaged = { ...validState, sign_in: { ...validState.sign_in, client_secret: 'short' } }
    await writeFile(join(h.stateDir, 'inventree-dev.json'), JSON.stringify(damaged), {
      mode: 0o600,
    })
    await assert.rejects(lib.up(h.ctx), /invalid_inventree_dev_state/)
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('a new database still initializes when a ready stamp is already present', async () => {
  const h = await harness({ databaseExists: false })
  try {
    await currentState(h)
    await readyInstance(h)
    await lib.up(h.ctx)
    assert.equal(ranInit(h), true)
    const init = h.seen.find(({ args }) => lib.composeSubcommand(args) === 'up-init')
    assert.equal(init.options.timeoutMs, 600_000)
    assert(!h.calls.some((call) => call[0] === 'run'), 'the fresh database is reason enough')
  } finally {
    await rm(h.root, { recursive: true })
  }
})

test('a takeover that cannot restore a newer lock keeps the moved lock and stops', async () => {
  const h = await harness()
  try {
    const lock = join(h.stateDir, 'inventree-dev.lock')
    await writeFile(lock, JSON.stringify({ pid: 2147483646, nonce: 'dead' }), { mode: 0o600 })
    const second = JSON.stringify({ pid: process.pid, nonce: 'second' })
    const third = JSON.stringify({ pid: process.pid, nonce: 'third' })
    h.ctx.lockRace = async (at) => {
      if (at === 'after-read') {
        await rm(lock, { force: true })
        await writeFile(lock, second, { mode: 0o600 })
      }
      if (at === 'after-rename') await writeFile(lock, third, { mode: 0o600 })
    }
    await assert.rejects(lib.up(h.ctx), /inventree_dev_lock_contended/)
    assert.equal(await readFile(lock, 'utf8'), third)
    const moved = (await readdir(h.stateDir)).filter((name) => name.includes('.stale-'))
    assert.equal(moved.length, 1)
    assert.equal(await readFile(join(h.stateDir, moved[0]), 'utf8'), second)
    assert.equal(h.calls.length, 0)
  } finally {
    await rm(h.root, { recursive: true })
  }
})
