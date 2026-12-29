const test = require('node:test')
const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const { join } = require('node:path')
const {
  agentChildEnvironment,
  apiChildEnvironment,
  developmentNeedsDocker,
  prepareDevelopment,
  recoverOnlyEnv,
  supervisedEnv,
} = require('../dev/stack.cjs')
const { resolveDevelopmentSettings } = require('../dev/settings.cjs')

function recorder(overrides = {}) {
  const calls = []
  const deps = {
    startServices: async () => calls.push('start-services'),
    serverIdentity: async (env) => {
      calls.push(env.INTAKE_DEV_ADMIN_URL ? 'identity-admin-url' : 'identity-state')
      return 'd'.repeat(32)
    },
    stateRoot: (env, target, scope) => {
      calls.push(`root:${target.kind}:${scope.serverId}`)
      return `/state/${target.kind}`
    },
    ...overrides,
  }
  return { calls, deps }
}

test('the supervisor starts the shared server before it resolves identity and the state root', async () => {
  const { calls, deps } = recorder()
  const prepared = await prepareDevelopment({}, { kind: 'fake' }, deps)
  assert.deepEqual(calls, ['start-services', 'identity-state', `root:fake:${'d'.repeat(32)}`])
  assert.equal(prepared.root, '/state/fake')
  assert.equal(prepared.serverId, 'd'.repeat(32))
})

test('an explicit admin URL skips the shared server and identifies by that URL', async () => {
  const { calls, deps } = recorder()
  await prepareDevelopment(
    { INTAKE_DEV_ADMIN_URL: 'postgresql://postgres:x@127.0.0.1:6543/postgres' },
    { kind: 'fake' },
    deps,
  )
  assert.deepEqual(calls, ['identity-admin-url', `root:fake:${'d'.repeat(32)}`])
})

test('a failed server start stops before any state root is chosen', async () => {
  const { calls, deps } = recorder({
    startServices: async () => {
      calls.push('start-services')
      throw new Error('development_setup_failed')
    },
  })
  await assert.rejects(prepareDevelopment({}, { kind: 'fake' }, deps), /development_setup_failed/)
  assert.deepEqual(calls, ['start-services'])
})

const { apiTargetEnv } = require('../dev/stack.cjs')

test('local-inventree starts the stack, reads the instance, then picks an instance-scoped root', async () => {
  const { calls, deps } = recorder({
    startLocalInventree: async () => calls.push('start-local-inventree'),
    readLocalInventree: async () => {
      calls.push('read-local-inventree')
      return { instanceId: '1'.repeat(32), readToken: 'inv-read-20261106' }
    },
    stateRoot: (env, target, scope) => {
      calls.push(`root:${target.kind}:${scope.serverId}:${scope.instanceId}`)
      return '/state/local'
    },
  })
  const target = {
    kind: 'local-inventree',
    origin: 'http://127.0.0.1:4320',
    credentialRef: 'local_inventree_dev',
  }
  const prepared = await prepareDevelopment({}, target, deps)
  assert.deepEqual(calls, [
    'start-local-inventree',
    'identity-state',
    'read-local-inventree',
    `root:local-inventree:${'d'.repeat(32)}:${'1'.repeat(32)}`,
  ])
  assert.equal(prepared.key, 'inv-read-20261106')
})

test('the API child gets the local origin, reference and state key without reading runnerConfig', () => {
  const target = {
    kind: 'local-inventree',
    origin: 'http://127.0.0.1:4320',
    credentialRef: 'local_inventree_dev',
  }
  const state = {
    version: 3,
    get runnerConfig() {
      throw new Error('runnerConfig is v1 only')
    },
  }
  assert.deepEqual(apiTargetEnv(target, state, 'inv-read-20261106', { readOnly: true }), {
    INTAKE_CREDENTIAL_REF: 'local_inventree_dev',
    INTAKE_DEV_API_KEY: 'inv-read-20261106',
    INTAKE_READ_ORIGIN: 'http://127.0.0.1:4320',
  })
  // The mock's API reads with the fake's reader token and never gets its writer token.
  const fake = {
    version: 1,
    readKey: 'owned-fake-reader-token',
    runnerConfig: {
      profile: { credential: 'owned-fake-writer-token', origin: 'http://127.0.0.1:4351' },
      deploymentId: 'dep',
    },
  }
  assert.deepEqual(apiTargetEnv({ kind: 'fake' }, fake, undefined, { readOnly: false }), {
    INTAKE_CREDENTIAL_REF: 'owned_development',
    INTAKE_DEV_API_KEY: 'owned-fake-reader-token',
    INTAKE_READ_ORIGIN: 'http://127.0.0.1:4351',
    INTAKE_DEPLOYMENT_ID: 'dep',
  })
  assert.deepEqual(apiTargetEnv({ kind: 'fake' }, fake, undefined, { readOnly: true }), {
    INTAKE_CREDENTIAL_REF: 'owned_development',
    INTAKE_DEV_API_KEY: 'owned-fake-reader-token',
    INTAKE_READ_ORIGIN: 'http://127.0.0.1:4351',
  })
})

const { serviceEnvironment, confirmLocalInventree } = require('../dev/stack.cjs')

test('children get the supervisor’s resolved state directory and never re-read an env file', () => {
  const env = serviceEnvironment({ PATH: '/bin' }, {}, () => '/resolved/state')
  assert.deepEqual(env, { PATH: '/bin', INTAKE_DEV_STATE: '/resolved/state', INTAKE_ENV_FILE: '' })
})

test("children get the services' log level from the resolved settings, and nothing else", () => {
  const env = serviceEnvironment(
    { PATH: '/bin' },
    { INTAKE_LOG_LEVEL: 'debug', UNRELATED_SETTING: 'x' },
    () => '/resolved/state',
  )
  assert.deepEqual(env, {
    PATH: '/bin',
    INTAKE_DEV_STATE: '/resolved/state',
    INTAKE_ENV_FILE: '',
    INTAKE_LOG_LEVEL: 'debug',
  })
})

test('a local instance reset between up and the supervisor lock is refused', async () => {
  const target = {
    kind: 'local-inventree',
    origin: 'http://127.0.0.1:4320',
    credentialRef: 'local_inventree_dev',
  }
  const prepared = {
    scope: { serverId: 'd'.repeat(32), instanceId: '1'.repeat(32) },
    key: 'inv-read-20261106',
  }
  await confirmLocalInventree({}, target, prepared, async () => ({
    instanceId: '1'.repeat(32),
    readToken: 'inv-read-20261106',
  }))
  for (const changed of [
    { instanceId: '2'.repeat(32), readToken: 'inv-read-20261106' },
    { instanceId: '1'.repeat(32), readToken: 'inv-other-20261106' },
  ]) {
    await assert.rejects(
      confirmLocalInventree({}, target, prepared, async () => changed),
      /local_inventree_changed_during_startup/,
    )
  }
  await confirmLocalInventree({}, { kind: 'fake' }, prepared, async () => {
    throw new Error('not read for other profiles')
  })
})

const { startSupervision } = require('../dev/stack.cjs')

test('supervision starts the stack with the shared child env, locks the root, then re-checks the instance', async () => {
  const calls = []
  let instance = { instanceId: '1'.repeat(32), readToken: 'inv-read-20261106' }
  const deps = {
    baseEnv: { PATH: '/bin' },
    stateDirectory: () => '/resolved/state',
    startServices: async () => calls.push('start-services'),
    startLocalInventree: async (env) => calls.push(['start-local', env]),
    serverIdentity: async () => 'd'.repeat(32),
    readLocalInventree: async () => {
      calls.push('read-local')
      return instance
    },
    stateRoot: () => '/state/local',
    privateState: async (root) => {
      calls.push(`lock:${root}`)
      return async () => calls.push('release')
    },
  }
  const target = {
    kind: 'local-inventree',
    origin: 'http://127.0.0.1:4320',
    credentialRef: 'local_inventree_dev',
  }
  const started = await startSupervision({}, target, deps)
  assert.deepEqual(calls, [
    ['start-local', { PATH: '/bin', INTAKE_DEV_STATE: '/resolved/state', INTAKE_ENV_FILE: '' }],
    'read-local',
    'lock:/state/local',
    'read-local',
  ])
  assert.deepEqual(started.serviceEnv, {
    PATH: '/bin',
    INTAKE_DEV_STATE: '/resolved/state',
    INTAKE_ENV_FILE: '',
  })
  calls.length = 0
  deps.readLocalInventree = async () => {
    calls.push('read-local')
    const seen = instance
    instance = { instanceId: '2'.repeat(32), readToken: 'inv-new-20261106' }
    return seen
  }
  await assert.rejects(startSupervision({}, target, deps), /local_inventree_changed_during_startup/)
  assert.deepEqual(
    calls.slice(-2),
    ['read-local', 'release'],
    'the lock is released when the re-check fails',
  )
})

test('fake supervision starts the shared server with the shared child env before the lock', async () => {
  const calls = []
  const started = await startSupervision(
    {},
    { kind: 'fake' },
    {
      baseEnv: { PATH: '/bin' },
      stateDirectory: () => '/resolved/state',
      startServices: async (env) => calls.push(['start-services', env]),
      startLocalInventree: async () => calls.push('start-local'),
      serverIdentity: async () => 'd'.repeat(32),
      readLocalInventree: async () => calls.push('read-local'),
      stateRoot: () => '/state/fake',
      privateState: async (root) => {
        calls.push(`lock:${root}`)
        return async () => {}
      },
    },
  )
  assert.deepEqual(calls, [
    ['start-services', { PATH: '/bin', INTAKE_DEV_STATE: '/resolved/state', INTAKE_ENV_FILE: '' }],
    'lock:/state/fake',
  ])
  assert.equal(started.prepared.root, '/state/fake')
})

const { applyRunnerConfigPath, startsApplyRunner } = require('../dev/stack.cjs')

test('the API target environment needs an explicit read-only decision', () => {
  const fake = {
    version: 1,
    runnerConfig: { profile: { credential: 'c', origin: 'o' }, deploymentId: 'd' },
  }
  assert.throws(
    () => apiTargetEnv({ kind: 'fake' }, fake, undefined, {}),
    /read_only_decision_required/,
  )
  assert.throws(
    () => apiTargetEnv({ kind: 'fake' }, fake, undefined),
    /read_only_decision_required/,
  )
  assert.throws(() => startsApplyRunner({ version: 1 }, undefined), /read_only_decision_required/)
})

test('a writable mock or writable designated local stack starts the apply runner', () => {
  const writer = { deploymentId: 'dep', runnerConfigPath: '/state/retained/runner.json' }
  assert.equal(startsApplyRunner({ version: 1 }, false), true)
  assert.equal(startsApplyRunner({ version: 1 }, true), false)
  assert.equal(startsApplyRunner({ version: 2 }, false), false)
  assert.equal(startsApplyRunner({ version: 2, writer }, false), true, 'a designated live app')
  assert.equal(startsApplyRunner({ version: 3 }, true), false)
  assert.equal(startsApplyRunner({ version: 3 }, false), false, 'not yet designated')
  assert.equal(startsApplyRunner({ version: 3, writer }, false), true)
  assert.equal(startsApplyRunner({ version: 3, writer }, true), false)
  assert.equal(applyRunnerConfigPath({ version: 3, writer }), writer.runnerConfigPath)
  assert.equal(applyRunnerConfigPath({ version: 1, runnerConfigPath: '/v1.json' }), '/v1.json')
})

test('a writable local stack gives the API its deployment and never the writer token', () => {
  const target = {
    kind: 'local-inventree',
    origin: 'http://127.0.0.1:4320',
    credentialRef: 'local_inventree_dev',
  }
  const WRITER = 'inv-planted0writer0token-20261211'
  // A token wherever a careless reader might find one: beside the writer block and in a
  // runner config shaped like the mock's.
  const state = {
    version: 3,
    writer: {
      runnerUrl: 'postgresql://intake_runner:x@127.0.0.1:55433/intake_dev_x',
      applyUrl: 'postgresql://intake_apply:x@127.0.0.1:55433/intake_dev_x',
      deploymentId: 'dep',
      runnerConfigPath: '/state/retained/runner.json',
      credential: WRITER,
    },
    runnerConfig: { profile: { credential: WRITER, origin: 'http://127.0.0.1:4320' } },
  }
  const env = apiTargetEnv(target, state, 'inv-read-20261106', { readOnly: false })
  assert.deepEqual(env, {
    INTAKE_CREDENTIAL_REF: 'local_inventree_dev',
    INTAKE_DEV_API_KEY: 'inv-read-20261106',
    INTAKE_READ_ORIGIN: 'http://127.0.0.1:4320',
    INTAKE_DEPLOYMENT_ID: 'dep',
  })
  for (const secret of [WRITER, 'intake_runner', 'intake_apply', 'runner.json']) {
    assert.equal(JSON.stringify(env).includes(secret), false, secret)
  }
  assert.equal(
    apiTargetEnv(target, state, 'inv-read-20261106', { readOnly: true }).INTAKE_DEPLOYMENT_ID,
    undefined,
  )
})

test('only a child given the secrets directory in its own settings receives it', () => {
  const shared = { PATH: '/bin', INTAKE_SECRETS_DIR: '/from/dotenv' }
  const scope = { INTAKE_BLOB_ROOT: '/state/blobs' }

  const media = supervisedEnv(shared, scope, { INTAKE_MEDIA_DECODER_IMAGE: 'sha256:x' })
  const api = supervisedEnv(shared, scope, { INTAKE_SECRETS_DIR: '/state/secrets' })

  assert.equal(media.INTAKE_SECRETS_DIR, undefined)
  assert.equal(media.PATH, '/bin')
  assert.equal(api.INTAKE_SECRETS_DIR, '/state/secrets')
})

test('the agent worker launches with its databases and protected origins, never the app origin', () => {
  const state = {
    version: 3,
    processingUrl: 'postgres://127.0.0.1/processing',
    schedulerUrl: 'postgres://127.0.0.1/scheduler',
  }
  const settings = { INTAKE_USE_MOCK_AI_AGENTS: 'false', INTAKE_RUN_AGENTS_IN_VM: 'true' }
  // The launcher's own values: its tailnet identity and target environment, as dev.cjs has them.
  const launch = (tailnetIdentity) =>
    agentChildEnvironment({
      resolved: resolveDevelopmentSettings(settings, { stateDirectory: '/state' }),
      settings,
      profile: 'shared-vm-agent/4',
      root: '/state/root',
      state,
      writerUrl: 'postgres://127.0.0.1/writer',
      publicOrigin: 'http://127.0.0.1:4330',
      tailnet: tailnetIdentity,
      targetEnv: { INTAKE_READ_ORIGIN: 'https://inventory.example.com' },
    })
  const tailnet = launch({ origin: 'https://bench.tailnet.ts.net', login: 'owner@example.com' })
  assert.equal(
    tailnet.INTAKE_AGENT_PROTECTED_ORIGINS,
    'http://127.0.0.1:4330,https://bench.tailnet.ts.net,https://inventory.example.com',
  )
  assert.equal(
    launch(undefined).INTAKE_AGENT_PROTECTED_ORIGINS,
    'http://127.0.0.1:4330,https://inventory.example.com',
  )
  assert.equal('INTAKE_ORIGIN' in tailnet, false)
  assert.equal(tailnet.INTAKE_PROCESSING_PROFILE, 'shared-vm-agent/4')
  assert.equal(tailnet.INTAKE_AGENT_STATE_ROOT, '/state/root/agents')
  assert.equal(tailnet.INTAKE_AGENT_DATABASE_URL, state.processingUrl)
  assert.equal(tailnet.INTAKE_AGENT_SCHEDULER_DATABASE_URL, state.schedulerUrl)
  assert.equal(tailnet.INTAKE_AGENT_WRITER_DATABASE_URL, 'postgres://127.0.0.1/writer')
  assert.equal(tailnet.INTAKE_VM_EVIDENCE_DELIVERY, 'file')
})

test('the session worker gets the pinned decoder image and no socket of its own', () => {
  const image = `sha256:${'a'.repeat(64)}`
  const settings = { INTAKE_USE_MOCK_AI_AGENTS: 'false', INTAKE_RUN_AGENTS_IN_VM: 'true' }
  const worker = agentChildEnvironment({
    resolved: resolveDevelopmentSettings(settings, { stateDirectory: '/state' }),
    settings,
    profile: 'shared-vm-agent/4',
    root: '/state/root',
    state: { version: 3, processingUrl: 'p', schedulerUrl: 's' },
    publicOrigin: 'http://127.0.0.1:4330',
    targetEnv: { INTAKE_READ_ORIGIN: 'https://inventory.example.com' },
    decoderImage: image,
  })
  assert.equal(worker.INTAKE_MEDIA_DECODER_IMAGE, image)
  assert.equal(worker.INTAKE_MEDIA_LOCAL_DECODER_OWNER, 'shared')
  // Its image tools share the host's local decoder owner with the media worker.
  assert.equal('INTAKE_MEDIA_DISPATCH_SOCKET' in worker, false)
})

test('docker is skipped only for a reap check that uses an external database and no VM', () => {
  const fake = { kind: 'fake' }
  const local = { kind: 'local-inventree' }
  const external = { INTAKE_DEV_ADMIN_URL: 'postgresql://postgres:x@127.0.0.1:1/postgres' }
  const image = { ...external, INTAKE_MEDIA_DECODER_IMAGE: `sha256:${'a'.repeat(64)}` }
  assert.equal(developmentNeedsDocker({}, fake, { reapAgents: false, managedVm: false }), true)
  assert.equal(
    developmentNeedsDocker(external, fake, { reapAgents: false, managedVm: false }),
    true,
  )
  assert.equal(developmentNeedsDocker(image, fake, { reapAgents: false, managedVm: false }), true)
  assert.equal(
    developmentNeedsDocker(external, fake, { reapAgents: true, managedVm: false }),
    false,
  )
  assert.equal(developmentNeedsDocker(external, fake, { reapAgents: true, managedVm: true }), true)
  assert.equal(
    developmentNeedsDocker(external, local, { reapAgents: true, managedVm: false }),
    true,
  )
  assert.equal(
    developmentNeedsDocker({ INTAKE_DEV_ADMIN_URL: '' }, fake, {
      reapAgents: true,
      managedVm: false,
    }),
    true,
  )
})

test('both children get the resolved profile and route, and no drain setting', () => {
  const state = { version: 3, processingUrl: 'p', schedulerUrl: 's' }
  const launch = (settings) => {
    const resolved = resolveDevelopmentSettings(settings, { stateDirectory: '/state' })
    const targetEnv = { INTAKE_READ_ORIGIN: 'https://inventory.example.com' }
    return {
      api: apiChildEnvironment({
        resolved,
        publicOrigin: 'http://127.0.0.1:4330',
        apiPort: 4331,
        state: { ...state, apiUrl: 'postgres://127.0.0.1/api' },
        targetEnv,
        targetKind: 'fake',
        secretsDir: '/state/secrets',
      }),
      worker: agentChildEnvironment({
        resolved,
        settings,
        profile: resolved.profile,
        root: '/state/root',
        state,
        publicOrigin: 'http://127.0.0.1:4330',
        targetEnv,
      }),
    }
  }
  const vm = { INTAKE_USE_MOCK_AI_AGENTS: 'false', INTAKE_RUN_AGENTS_IN_VM: 'true' }
  for (const settings of [vm, {}]) {
    const children = launch(settings)
    const expectedProfile = settings.INTAKE_RUN_AGENTS_IN_VM
      ? 'shared-vm-agent/4'
      : 'synthetic-session/1'
    assert.equal(children.api.INTAKE_PROCESSING_PROFILE, expectedProfile)
    assert.equal(children.worker.INTAKE_PROCESSING_PROFILE, expectedProfile)
    assert.equal(children.api.INTAKE_SYNTHETIC_ROUTE, 'local')
    assert.equal(children.worker.INTAKE_SYNTHETIC_ROUTE, 'local')
    assert.equal('INTAKE_VM_AGENT_DRAIN' in children.api, false)
    assert.equal('INTAKE_VM_AGENT_DRAIN' in children.worker, false)
  }
  // The rest of the API child's settings, as dev.cjs started it before.
  assert.deepEqual(launch(vm).api, {
    INTAKE_ORIGIN: 'http://127.0.0.1:4330',
    INTAKE_DEV_LISTEN_PORT: '4331',
    INTAKE_DATABASE_URL: 'postgres://127.0.0.1/api',
    INTAKE_READ_ORIGIN: 'https://inventory.example.com',
    INTAKE_PROCESSING_PROFILE: 'shared-vm-agent/4',
    INTAKE_SYNTHETIC_ROUTE: 'local',
    INTAKE_TARGET_PROFILE: 'fake',
    INTAKE_SECRETS_DIR: '/state/secrets',
  })
})

test('the recover-only check gets the worker environment in its check mode', () => {
  const settings = {
    INTAKE_USE_MOCK_AI_AGENTS: 'false',
    INTAKE_RUN_AGENTS_IN_VM: 'true',
  }
  const resolved = resolveDevelopmentSettings(settings, { stateDirectory: '/state' })
  const agentEnv = agentChildEnvironment({
    resolved,
    settings,
    profile: resolved.profile,
    root: '/state/root',
    state: { version: 3, processingUrl: 'p', schedulerUrl: 's' },
    publicOrigin: 'http://127.0.0.1:4330',
    targetEnv: { INTAKE_READ_ORIGIN: 'https://inventory.example.com' },
  })
  assert.equal('INTAKE_AGENT_RECOVER_ONLY' in agentEnv, false)
  const shared = { PATH: '/bin' }
  const env = recoverOnlyEnv(shared, { INTAKE_BLOB_ROOT: '/state/blobs' }, agentEnv)

  assert.equal(env.INTAKE_AGENT_RECOVER_ONLY, '1')
  assert.equal(env.INTAKE_PROCESSING_PROFILE, 'shared-vm-agent/4')
  assert.equal(env.INTAKE_BLOB_ROOT, '/state/blobs')
  assert.equal(env.PATH, '/bin')
})

test('a requested sign-in mode reaches the API whole, and is never started as anything else', () => {
  const intakeRequire = createRequire(join(__dirname, '../../intake-server/package.json'))
  const { accessSettings } = intakeRequire('#/access/settings.ts')
  const tailnet = { origin: 'https://bench.example-tailnet.ts.net', login: 'owner@example.com' }
  const launch = (settings, served = tailnet) => {
    const env = apiChildEnvironment({
      resolved: resolveDevelopmentSettings({ INTAKE_USE_LOCAL_INVENTREE: 'true', ...settings }),
      publicOrigin: 'http://127.0.0.1:4330',
      apiPort: 4331,
      state: { apiUrl: 'postgres://127.0.0.1/api' },
      targetEnv: {
        INTAKE_READ_ORIGIN: 'http://127.0.0.1:4320',
        INTAKE_DEV_API_KEY: 'key',
        INTAKE_CREDENTIAL_REF: 'local',
      },
      targetKind: 'local-inventree',
      secretsDir: '/state/secrets',
      tailnet: served,
    })
    const config = {
      origin: env.INTAKE_ORIGIN,
      secretsDir: env.INTAKE_SECRETS_DIR,
      apiKey: env.INTAKE_DEV_API_KEY,
      credentialRef: env.INTAKE_CREDENTIAL_REF,
    }
    return accessSettings(env, config)
  }
  const signIn = {
    INTAKE_ACCESS_MODE: 'inventree-login',
    INTAKE_SIGN_IN_CLIENT_ID: 'bench-intake',
    INTAKE_OWNER_USER_ID: '7',
  }
  const complete = {
    issuer: 'http://127.0.0.1:4320/o',
    clientId: 'bench-intake',
    ownerUserId: '7',
    publicOrigins: ['http://127.0.0.1:4330', tailnet.origin],
  }
  assert.deepEqual(launch(signIn), { mode: 'inventree-login', signIn: complete, missing: [] })
  assert.deepEqual(launch(signIn, null).signIn.publicOrigins, ['http://127.0.0.1:4330'])

  // Incomplete settings still ask for sign-in; the API then waits for setup.
  assert.deepEqual(launch({ INTAKE_ACCESS_MODE: 'inventree-login' }), {
    mode: 'inventree-login',
    signIn: undefined,
    missing: ['INTAKE_SIGN_IN_CLIENT_ID', 'INTAKE_OWNER_USER_ID'],
  })
  const { INTAKE_ACCESS_MODE: _mode, ...valuesOnly } = signIn
  assert.deepEqual(launch(valuesOnly), { mode: 'development-key' })
})

const { setupWriterEnvironment } = require('../dev/stack.cjs')

test('setup is told where the writer token is only to write or to designate', () => {
  const TOKEN_FILE = '/private/live/writer-token'
  const live = { kind: 'read-only', origin: 'https://inventory.example.invalid', live: true }
  const { live: _live, ...reading } = live
  const environment = (target, options = {}) =>
    setupWriterEnvironment({
      target,
      resolved: {
        readOnly: Boolean(options.readOnly),
        live: target.live ? { writerTokenFile: TOKEN_FILE } : null,
      },
      publicOrigin: 'http://127.0.0.1:4330',
      readKey: 'synthetic-read-token',
      designation: options.designation ?? null,
      reapAgents: Boolean(options.reapAgents),
    })
  const writes = { INTAKE_INVENTREE_WRITABLE: '1', INTAKE_ORIGIN: 'http://127.0.0.1:4330' }
  assert.deepEqual(environment(live), { ...writes, INTAKE_INVENTREE_WRITER_TOKEN_FILE: TOKEN_FILE })
  assert.deepEqual(environment({ kind: 'local-inventree' }), writes)
  const designation = { confirmOrigin: live.origin, label: 'Workshop' }
  assert.deepEqual(environment(live, { designation }), {
    INTAKE_INVENTREE_WRITER_TOKEN_FILE: TOKEN_FILE,
    INTAKE_DEV_API_KEY: 'synthetic-read-token',
    INTAKE_DESIGNATE_ORIGIN: live.origin,
    INTAKE_DESIGNATE_LABEL: 'Workshop',
  })
  for (const [target, options] of [
    [live, { reapAgents: true }],
    [{ kind: 'local-inventree' }, { reapAgents: true }],
    [{ kind: 'local-inventree' }, { readOnly: true }],
    [reading, { readOnly: true }],
    [{ kind: 'fake' }, {}],
  ]) {
    assert.deepEqual(environment(target, options), {}, JSON.stringify([target, options]))
  }
})

test('no app process of a live app is told where the writer token is', () => {
  const settings = {
    INTAKE_INVENTREE_URL: 'https://inventory.example.invalid',
    INTAKE_INVENTREE_TOKEN: 'synthetic-read-token',
    INTAKE_INVENTREE_READ_ONLY: 'false',
    INTAKE_INVENTREE_WRITE_ORIGIN: 'https://inventory.example.invalid',
    INTAKE_INVENTREE_WRITER_TOKEN_FILE: '/private/live/writer-token',
    INTAKE_ACCESS_MODE: 'inventree-login',
    INTAKE_USE_MOCK_AI_AGENTS: 'false',
  }
  const resolved = resolveDevelopmentSettings(settings, {
    stateDirectory: '/state',
    repository: '/work/repository',
  })
  const target = {
    kind: 'read-only',
    origin: settings.INTAKE_INVENTREE_URL,
    credentialRef: 'synthetic',
    live: true,
  }
  const state = {
    version: 2,
    apiUrl: 'postgres://api',
    writer: {
      runnerUrl: 'postgres://intake_runner',
      applyUrl: 'postgres://intake_apply',
      deploymentId: 'dep',
      runnerConfigPath: '/state/retained/runner.json',
    },
  }
  const targetEnv = apiTargetEnv(target, state, 'synthetic-read-token', { readOnly: false })
  assert.equal(targetEnv.INTAKE_DEPLOYMENT_ID, 'dep')
  const shared = {
    resolved,
    settings,
    state,
    targetEnv,
    publicOrigin: 'http://127.0.0.1:4330',
    profile: resolved.profile,
    root: '/state',
  }
  for (const env of [
    apiChildEnvironment({ ...shared, apiPort: 4331, targetKind: target.kind, secretsDir: '/s' }),
    agentChildEnvironment(shared),
    serviceEnvironment({ PATH: '/bin' }, settings, () => '/state'),
  ]) {
    assert.doesNotMatch(JSON.stringify(env), /writer-token|WRITER_TOKEN|intake_apply|runner\.json/)
  }
})
