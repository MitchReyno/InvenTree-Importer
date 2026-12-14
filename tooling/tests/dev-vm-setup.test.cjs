const test = require('node:test')
const assert = require('node:assert/strict')
const { execFile } = require('node:child_process')
const { createHash } = require('node:crypto')
const { chmod, mkdtemp, mkdir, readFile, rm, stat, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const {
  runVmSetup,
  refreshRunner,
  startManagedVm,
  startLocalBuild,
  openTurnAdmission,
  hostToolEnv,
  staleImageWarning,
  failureLine,
} = require('../dev/vm-setup.cjs')
const { GUEST_LOAD } = require('../dev/vm-provision.cjs')
const { sourceDigest } = require('../dev/runner-digest.cjs')
const { keeperConfig, keeperMarker } = require('../dev/vm-keeper.cjs')

const REPOSITORY = resolve(__dirname, '../..')
/** The checkout's digest, read once: other test files add and remove files under its inputs. */
const DIGEST = sourceDigest(REPOSITORY)
const digestOf = () => DIGEST
const GUEST_DIR = '/home/dev/bench-intake-guest'
const SERVICES = {
  claude: ['bench-claude-egress', 'bench-claude-management', 'bench-claude-catalog'],
  codex: ['bench-codex-egress', 'bench-codex-management'],
}
const MANAGEMENT = new Set(['bench-claude-management', 'bench-codex-management'])
const MOUNTS = {
  'bench-claude-egress': ['egress'],
  'bench-claude-management': ['claude-store', 'claude-versions', 'egress', 'guest'],
  'bench-claude-catalog': ['claude-versions', 'claude-versions/key/checks', 'egress', 'guest'],
  'bench-codex-egress': ['codex-egress', 'codex-management-egress'],
  'bench-codex-management': [
    'codex-egress',
    'codex-management-egress',
    'codex-state',
    'codex-threads/subscription',
    'codex-versions',
    'guest',
  ],
}
/** The keeper's retire socket's directory, which only the management containers mount. */
const EXTERNAL_MOUNTS = {
  'bench-claude-management': ['/run/bench-turn-keeper-retire'],
  'bench-codex-management': ['/run/bench-turn-keeper-retire'],
}

const sha256 = (content) => createHash('sha256').update(content).digest('hex')

/** A host key file's bytes and modification time, or null when it is absent. */
async function keyFileSnapshot(path) {
  try {
    const { mtimeMs } = await stat(path)
    return { bytes: await readFile(path, 'utf8'), mtimeMs }
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

/** Puts an operator key file left by an earlier setup on the host, as that setup made it. */
async function hostKey(fake, content) {
  await mkdir(join(fake.root, 'state'), { recursive: true })
  await writeFile(fake.keyFile, content)
}

/** A stable fake container ID for a name, as Docker's short IDs look. */
const containerId = (name) => sha256(`container ${name}`).slice(0, 12)

/** Turn containers are named for their run's UUID. */
const RUN = '11111111-2222-4333-8444-555555555555'
const OTHER_RUN = '66666666-7777-4888-9999-000000000000'
const LATE_RUN = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

/** The guest's boot time, and container creation times either side of it. */
const GUEST_BOOT_SECONDS = Date.parse('2026-12-04T02:00:00Z') / 1000
const BEFORE_BOOT = '2026-12-04T01:59:59.999999999Z'
const AFTER_BOOT = '2026-12-04T02:00:00.000000001Z'

/**
 * A fake host and guest behind the injected `exec`. Host pairing and key files are real files in a
 * temporary directory; the guest's state is held here. Mutating commands are recorded in `actions`.
 * `guestKey` is a key an earlier setup left in the guest: null when absent, '' when empty, or the
 * key's SHA-256.
 */
async function world(t, initial = {}) {
  const root = await mkdtemp(join(tmpdir(), 'vm-setup-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const policy = sha256(
    await readFile(join(REPOSITORY, 'tooling/deployment/guest/browser-seccomp.json')),
  )
  const memoryScript = sha256(
    await readFile(join(REPOSITORY, 'tooling/deployment/guest/memory.sh')),
  )
  const state = {
    missingTools: [],
    vmStatus: '',
    // A VM created from the template gets its size.
    vmCpus: 4,
    vmMemoryGib: 4,
    vmDiskGib: 20,
    localLabel: null,
    // Every runner image the guest holds, the current one included.
    guestImages: new Set(),
    // Turn containers by name: the image ID each uses and whether it runs.
    turns: {},
    localRole: 'runner',
    // The local runner tag's image, every local image by ID with its digest label, and the
    // build and transfer tags with what each names.
    localImageId: 'sha256:local-0',
    localImages: {},
    localRoles: {},
    tags: {},
    guestLabel: null,
    guestImageId: null,
    guestPairing: false,
    guestDirExists: false,
    sessions: false,
    guestCa: null,
    guestKey: null,
    policyHash: null,
    // The guest memory script's installed copy, written only after it ran.
    memoryHash: null,
    // The installed turn keeper's code marker and config, as its probe prints them.
    keeper: { marker: '', config: '' },
    // Closes and drains of a keeper left as it is.
    fences: 0,
    // The keeper's admission, as the installer, the fence and `open` leave it.
    admission: 'none',
    containers: {},
    // Readiness probes each management container answers "not ready" before its import finishes;
    // `fail` with `never ready <name>` keeps it importing.
    importingProbes: {},
    // Readiness answers and keeper opens, in order.
    admissionLog: [],
    reader: false,
    fail: new Set(),
    ...initial,
  }
  const actions = []
  const plan = {
    name: 'bench-agent-test',
    image: 'bench-intake-runner:personal-test',
    guestDir: null,
    pair: join(root, 'state', 'vm-pair'),
    port: '14313',
    tools: true,
    keepRunning: false,
  }
  // Where an earlier setup kept the operator key; nothing reads or writes it any more.
  const keyFile = join(root, 'state', 'vm-operator-key')

  const provision = (provider) => {
    for (const name of SERVICES[provider]) {
      state.containers[name] = {
        image: state.guestImageId,
        running: !state.fail.has(`dies ${name}`),
        status: state.fail.has(`restarts ${name}`) ? 'restarting' : undefined,
        mounts: [
          ...MOUNTS[name].map((entry) => `${GUEST_DIR}/${entry}`),
          ...(EXTERNAL_MOUNTS[name] ?? []),
        ],
      }
    }
  }

  const failIf = (name) => {
    if (state.fail.has(name)) {
      throw new Error('command_failed')
    }
  }

  const fileProbe = (value) => {
    if (value === null) {
      return 'absent\n'
    }
    return value === '' ? 'empty\n' : `present\n${value}  -\n`
  }

  const guest = async (args) => {
    const [first, second] = args
    if (first === 'sudo' && second === 'sh' && args[3].includes('bench-turn status')) {
      failIf('keeper probe')
      if (args.at(-1) !== (state.installClaim ?? 'none')) {
        return `owner ${state.installClaim}\n`
      }
      state.installClaim = args.at(-2)
      state.lockedProbe = args[3].includes('flock 9')
      const ready = state.keeper.marker && state.keeper.ready !== false ? 'ready' : ''
      return `${state.keeper.marker}\n${state.keeper.config}\n${ready}\n`
    }
    if (first === 'sudo' && second === 'sh' && args[3].includes('timeout 30 bench-turn close')) {
      assert.ok(args[3].includes('flock 9'))
      assert.equal(args.at(-1), state.installClaim)
      failIf('fence')
      state.fences += 1
      state.admission = 'closed'
      return ''
    }
    if (first === 'sudo' && second === 'sh' && args[3].includes('bench-turn open')) {
      assert.ok(args[3].includes('flock 9'))
      assert.equal(args.at(-2), state.installClaim)
      failIf('open turns')
      assert.equal(args.at(-1), state.keeper.config && JSON.parse(state.keeper.config).digest)
      state.admission = 'open'
      state.admissionLog.push('open')
      return '{"ok":true,"open":true}\n'
    }
    if (first === 'sh' && args.includes('printf %s "$HOME"')) {
      return '/home/dev'
    }
    // Only root can see into `guest/`, as on the real guest.
    if (first === 'sudo' && second === 'sh' && args[3].includes('echo complete')) {
      failIf('guest probe')
      if (state.guestPairing) {
        return 'complete\n'
      }
      return state.guestDirExists ? 'present\n' : 'absent\n'
    }
    if (first === 'sudo' && second === 'sh' && args.at(-1).endsWith('/sessions')) {
      return state.sessions ? 'present\n' : 'absent\n'
    }
    if (first === 'sudo' && second === 'install') {
      actions.push('create sessions')
      state.sessions = true
      return ''
    }
    if (first === 'sudo' && second === 'python3') {
      // The guest's key against its certificate.
      failIf('guest pairing invalid')
      return ''
    }
    if (first === 'sudo' && second === 'cat') {
      return state.fail.has('guest certificate from elsewhere') ? 'other cert' : 'guest cert'
    }
    if (first === 'sudo' && second === 'sh') {
      failIf('guest probe')
      const path = args.at(-1)
      if (path.endsWith('/operator/key')) {
        return fileProbe(state.guestKey)
      }
      if (path.endsWith('/guest/ca.pem')) {
        return fileProbe(state.guestCa)
      }
      if (path === '/usr/local/sbin/bench-guest-memory') {
        return fileProbe(state.memoryHash)
      }
      return fileProbe(state.policyHash)
    }
    if (first === 'cat' && second === '/proc/stat') {
      return `cpu  1 2 3\nbtime ${GUEST_BOOT_SECONDS}\nprocesses 9\n`
    }
    if (first === 'sudo' && second === 'bench-turn' && args[2] === 'sweep') {
      if (state.keeper.noSweep) {
        throw new Error('unsupported keeper command')
      }
      const byId = new Map(Object.keys(state.turns).map((name) => [containerId(name), name]))
      assert.ok(
        args.slice(3).every((id) => id.length === 64 && byId.has(id.slice(0, 12))),
        'removed by ID',
      )
      const names = args.slice(3).map((id) => byId.get(id.slice(0, 12)))
      assert.ok(
        names.every((name) => !state.turns[name]?.running),
        'never a running turn',
      )
      actions.push(`keeper sweeps ${names.join(' ')}`)
      for (const name of names) {
        delete state.turns[name]
      }
      return ''
    }
    if (first === 'sudo' && second === 'docker') {
      const rest = args.slice(2)
      if (rest[0] === 'inspect' && rest[2] === '{{.Id}} {{.Created}}') {
        const byId = new Map(Object.keys(state.turns).map((name) => [containerId(name), name]))
        return rest
          .slice(3)
          .map((id) => {
            const turn = state.turns[byId.get(id)]
            return `${id}${'0'.repeat(52)} ${turn.created ?? BEFORE_BOOT}\n`
          })
          .join('')
      }
      if (rest[0] === 'ps') {
        failIf('list turns')
        assert.ok(rest.includes('name=^bench-tool-') && rest.includes('status=exited'))
        // Docker's name filter matches the prefix; the launcher checks the full name.
        return Object.entries(state.turns)
          .filter(([, turn]) => !turn.running)
          .map(([name]) => `${containerId(name)} ${name}\n`)
          .join('')
      }
      if (rest[0] === 'image' && rest[1] === 'prune') {
        failIf('prune')
        assert.ok(rest.includes('label=org.bench-intake.image-role=runner'))
        const used = new Set(
          [...Object.values(state.containers), ...Object.values(state.turns)].map(
            (container) => container.image,
          ),
        )
        const unused = [...state.guestImages].filter(
          (id) => id !== state.guestImageId && !used.has(id),
        )
        if (unused.length === 0) {
          return 'Total reclaimed space: 0B\n'
        }
        actions.push(`prune ${unused.length} runner images`)
        for (const id of unused) {
          state.guestImages.delete(id)
        }
        return `Deleted Images:\n...\nTotal reclaimed space: ${unused.length * 4.8}GB\n`
      }
      if (rest[0] === 'image' && rest[1] === 'inspect') {
        if (!state.guestImageId) {
          throw new Error('command_failed')
        }
        return rest[3] === '{{.Id}}'
          ? state.guestImageId
          : `${state.guestLabel ?? '<no value>'}|runner`
      }
      if (rest[0] === 'inspect') {
        const container = state.containers[rest.at(-1)]
        if (!container) {
          throw new Error('command_failed')
        }
        // Only the fields `containerState` asks for.
        assert.equal(rest[2], '{{.Image}}|{{.State.Status}}|{{range .Mounts}}{{.Source}};{{end}}')
        const mounts = container.mounts.map((mount) => `${mount};`).join('')
        const status = container.status ?? (container.running ? 'running' : 'exited')
        return `${container.image}|${status}|${mounts}`
      }
      if (rest[0] === 'rm') {
        actions.push(`remove ${rest.at(-1)}`)
        delete state.containers[rest.at(-1)]
        return ''
      }
      if (rest[0] === 'exec') {
        // Only the management processes' readiness file, which their tmpfs holds once imported.
        const name = rest[1]
        assert.ok(MANAGEMENT.has(name), name)
        assert.deepEqual(rest.slice(2), ['test', '-s', '/tmp/bench-status/ready'])
        const importing = (state.importingProbes[name] ?? 0) > 0
        if (
          !state.containers[name]?.running ||
          importing ||
          state.fail.has(`never ready ${name}`)
        ) {
          state.importingProbes[name] = Math.max(0, (state.importingProbes[name] ?? 0) - 1)
          state.admissionLog.push(`not ready ${name}`)
          throw new Error('command_failed')
        }
        state.admissionLog.push(`ready ${name}`)
        return ''
      }
      if (rest[0] === 'start') {
        const name = rest[1]
        actions.push(`start ${name}`)
        failIf(`start ${name}`)
        state.containers[name].running = true
        delete state.containers[name].status
        return ''
      }
    }
    throw new Error(`unexpected guest command: ${args.join(' ')}`)
  }

  const exec = async (command, args, options) => {
    if (command === 'sh' && args[1].includes('openssl verify')) {
      // `cd` checks the host side; `printf` checks the guest's certificate against the host CA.
      failIf(args[1].startsWith('cd') ? 'host pairing invalid' : 'guest certificate from elsewhere')
      return ''
    }
    if (command === 'sh' && args[1] === 'command -v "$1"') {
      if (state.missingTools.includes(args[3])) {
        throw new Error('command_failed')
      }
      return `/usr/bin/${args[3]}`
    }
    if (command === 'limactl') {
      if (args[0] === 'list' && args[2].includes('{{.CPUs}}')) {
        const memory = state.vmMemoryGib * 1024 ** 3
        const disk = state.vmDiskGib * 1024 ** 3
        return `bench-agent-other 2 2147483648 1\nbench-agent-test ${state.vmCpus} ${memory} ${disk}\n`
      }
      if (args[0] === 'edit') {
        assert.notEqual(state.vmStatus, 'Running', 'Lima resizes a stopped VM only')
        actions.push(`edit vm ${args.slice(1, -1).join(' ')}`)
        const flag = (name) => args.find((arg) => arg.startsWith(`--${name}=`))?.split('=')[1]
        state.vmCpus = Number(flag('cpus') ?? state.vmCpus)
        state.vmMemoryGib = Number(flag('memory') ?? state.vmMemoryGib)
        state.vmDiskGib = Number(flag('disk') ?? state.vmDiskGib)
        return ''
      }
      if (args[0] === 'list') {
        failIf('list vms')
        // Lima lists every instance; the named one is absent until it is created.
        const other = 'bench-agent-other Running\n'
        return state.vmStatus === '' ? other : `${other}bench-agent-test ${state.vmStatus}\n`
      }
      if (args[0] === 'start') {
        actions.push(state.vmStatus === '' ? 'create vm' : 'boot vm')
        failIf('start vm')
        state.vmStatus = 'Running'
        return ''
      }
      if (args[0] === 'stop') {
        actions.push('stop vm')
        failIf('stop vm')
        state.vmStatus = 'Stopped'
        return ''
      }
      if (args[0] === 'shell') {
        return guest(args.slice(3))
      }
    }
    if (command === 'docker') {
      if (args[0] === 'image' && args[1] === 'inspect' && args[3] === '{{.Id}}') {
        // A build or transfer tag, read for the ID it names or to see that it exists.
        if (!(args[4] in state.tags)) {
          throw new Error('command_failed')
        }
        return `${state.tags[args[4]]}\n`
      }
      if (args[0] === 'image' && args[1] === 'inspect' && args.at(-1) in state.tags) {
        // A pin, read for the labels of the image it holds.
        const id = state.tags[args.at(-1)]
        return `${id}|${state.localImages[id]}|${state.localRoles[id] ?? 'runner'}`
      }
      if (args[0] === 'image' && args[1] === 'inspect') {
        assert.equal(
          args.at(-1),
          plan.image,
          'only the runner tag or a pin is inspected for labels',
        )
        if (state.localLabel === null) {
          throw new Error('command_failed')
        }
        // An image's ID and labels are fixed together.
        state.localImages[state.localImageId] = state.localLabel
        return `${state.localImageId}|${state.localLabel}|${state.localRole}`
      }
      if (args[0] === 'image' && args[1] === 'tag') {
        // By ID, by a build's own tag or pin, or the runner tag itself.
        if (args[2] === plan.image) {
          if (state.localLabel === null) {
            throw new Error('command_failed')
          }
          state.localImages[state.localImageId] = state.localLabel
          state.localRoles[state.localImageId] = state.localRole
        }
        const id = args[2] === plan.image ? state.localImageId : (state.tags[args[2]] ?? args[2])
        assert.ok(id in state.localImages, `tags a known image: ${args[2]}`)
        assert.match(args[3], /^bench-intake-runner-transfer:(load|pin)-[0-9a-f]{16}$/)
        state.tags[args[3]] = id
        return ''
      }
      if (args[0] === 'image' && args[1] === 'ls') {
        return args[3] in state.tags ? 'abc123\n' : ''
      }
      if (args[0] === 'image' && args[1] === 'rm') {
        if (!(args[2] in state.tags)) {
          throw new Error('command_failed')
        }
        const id = state.tags[args[2]]
        delete state.tags[args[2]]
        // An image goes with its last tag.
        const tagged = id === state.localImageId || Object.values(state.tags).includes(id)
        if (id in state.localImages && !tagged) {
          delete state.localImages[id]
        }
        return ''
      }
      const target = args.includes('personal') ? 'runner' : args.includes('-f') ? 'app' : 'guest'
      actions.push(`build ${target}`)
      failIf(`build ${target}`)
      const label = args[args.indexOf('--label') + 1].split('=')[1]
      const tag = args[args.indexOf('-t') + 1]
      if (target === 'runner') {
        // The runner is built from this build's own base images.
        const buildArg = (name) => args.find((arg) => arg.startsWith(`${name}=`)).split('=')[1]
        assert.equal(state.tags[buildArg('APP_IMAGE')], `app ${label}`)
        assert.equal(state.tags[buildArg('PERSONAL_TOOLS_IMAGE')], `guest ${label}`)
        state.builds = (state.builds ?? 0) + 1
        state.localImageId = `sha256:local-${state.builds}`
        state.localImages[state.localImageId] = label
        state.localLabel = label
        state.localRole = 'runner'
        const tags = args.flatMap((arg, index) => (args[index - 1] === '-t' ? [arg] : []))
        assert.deepEqual(tags[0], plan.image)
        assert.match(tags[1], /^bench-intake-runner-transfer:build-[0-9a-f]{16}$/)
        state.tags[tags[1]] = state.localImageId
      } else {
        const repository = target === 'app' ? 'bench-intake-app' : 'bench-intake-personal-guest'
        assert.match(tag, new RegExp(`^${repository}:build-[0-9a-f]{16}$`))
        state.tags[tag] = `${target} ${label}`
      }
      return ''
    }
    if (command === 'bash' && args[0] === '-o') {
      const [transfer, vm, image] = args.slice(5)
      assert.deepEqual([vm, image], [plan.name, plan.image])
      assert.ok(transfer in state.tags, 'the transfer tag names the image to load')
      actions.push('load runner')
      if (state.fail.has('guest disk full')) {
        options.stderr(
          'guest: failed to ingest "blobs/sha256/bc21": failed to copy: write /var/lib/docker/containerd/ingest/data: no space left on device',
        )
        throw new Error('command_failed')
      }
      if (state.fail.has('host disk full')) {
        options.stderr('write /var/lib/docker/tmp/docker-export: no space left on device')
        throw new Error('command_failed')
      }
      failIf('load runner')
      state.guestLabel = state.localImages[state.tags[transfer]]
      // Each load gives a new image ID, as a rebuilt image does.
      state.loads = (state.loads ?? 0) + 1
      state.guestImageId = `sha256:${state.guestLabel}-${state.loads}`
      state.guestImages.add(state.guestImageId)
      return ''
    }
    if (command === 'bash') {
      const script = args[0].split('/').at(-1)
      actions.push(script)
      failIf(script)
      if (script === 'pair.sh') {
        await mkdir(args[2], { recursive: true })
        for (const file of ['ca.pem', 'cert.pem', 'key.pem']) {
          await writeFile(join(args[2], file), `${file} from this pairing`)
        }
        state.guestPairing = true
        state.sessions = true
        state.guestCa = sha256('ca.pem from this pairing')
      } else if (script === 'browser-policy.sh') {
        state.policyHash = policy
      } else if (script === 'turn-keeper.sh') {
        const [vm, guestDir, image, digest, marker] = args.slice(1)
        assert.deepEqual(
          [vm, guestDir, image, digest],
          [plan.name, GUEST_DIR, plan.image, await DIGEST],
        )
        assert.equal(marker, await keeperMarker(REPOSITORY))
        assert.equal(args[6], state.installClaim)
        state.keeper = { marker, config: keeperConfig({ guestDir, image, digest }) }
        state.admission = 'closed'
      } else if (script === 'guest-memory.sh') {
        assert.deepEqual(args.slice(1), [plan.name])
        state.memoryHash = memoryScript
      } else if (script === 'personal-claude.sh' || script === 'personal-codex.sh') {
        // Neither script takes an operator key file or a browser origin.
        assert.deepEqual(args.slice(1), [plan.name, GUEST_DIR, plan.image])
        provision(script === 'personal-claude.sh' ? 'claude' : 'codex')
      }
      return ''
    }
    throw new Error(`unexpected command: ${command} ${args.join(' ')}`)
  }

  const output = []
  const write = { out: (text) => output.push(text), err: () => {} }
  // A test may wrap `fake.exec`; setup and refresh go through whatever it is then.
  const viaFake = (...args) => fake.exec(...args)
  const setup = (overrides = {}) =>
    runVmSetup({
      plan: { ...plan, ...overrides.plan },
      repository: REPOSITORY,
      exec: viaFake,
      env: overrides.env,
      write,
      signal: overrides.signal,
      settleMs: 0,
      readyTimeoutMs: overrides.readyTimeoutMs,
      readyPollMs: 0,
      digestOf,
      serialise: overrides.serialise ?? (() => () => {}),
      checkRelays: overrides.checkRelays ?? (() => {}),
    })
  const refresh = (overrides = {}) =>
    refreshRunner({
      plan: { ...plan, ...overrides.plan },
      guestDir: GUEST_DIR,
      repository: REPOSITORY,
      exec: viaFake,
      env: overrides.env,
      write,
      settleMs: 0,
      readyTimeoutMs: overrides.readyTimeoutMs,
      readyPollMs: 0,
      freshBoot: overrides.freshBoot,
      signal: overrides.signal,
      localBuild: overrides.localBuild,
      digestOf,
      checkRelays: overrides.checkRelays ?? (() => {}),
    })
  const fake = { state, actions, output, plan, keyFile, root, exec, setup, refresh, policy }
  return fake
}

const FRESH_ORDER = [
  'create vm',
  'build app',
  'build guest',
  'build runner',
  'turn-keeper.sh',
  'load runner',
  'pair.sh',
  'browser-policy.sh',
  'guest-memory.sh',
  'personal-claude.sh',
  'personal-codex.sh',
  'stop vm',
]

test('a fresh setup runs every step in order and stops the VM it started', async (t) => {
  const fake = await world(t)
  await fake.setup()
  assert.deepEqual(fake.actions, FRESH_ORDER)
  // Installed closed, then reopened for the loaded image once the services run.
  assert.equal(fake.state.admission, 'open')
  assert.match(fake.output.join(''), /Turn admission: done/)
  // No operator key is made on either side.
  assert.equal(await keyFileSnapshot(fake.keyFile), null)
  assert.equal(fake.state.guestKey, null)
  const text = fake.output.join('')
  assert.match(text, /INTAKE_USE_MOCK_AI_AGENTS=false/)
  assert.match(text, /INTAKE_RUN_AGENTS_IN_VM=true/)
})

test('setup reopens admission only once each management process has imported its credentials', async (t) => {
  const fake = await world(t)
  fake.state.importingProbes = { 'bench-claude-management': 2, 'bench-codex-management': 1 }
  await fake.setup()
  assert.deepEqual(fake.state.admissionLog, [
    'not ready bench-claude-management',
    'not ready bench-claude-management',
    'ready bench-claude-management',
    'not ready bench-codex-management',
    'ready bench-codex-management',
    'open',
  ])
  assert.equal(fake.state.admission, 'open')
})

test('a management process that never finishes importing stops setup with admission closed', async (t) => {
  const fake = await world(t)
  fake.state.fail.add('never ready bench-codex-management')
  await assert.rejects(fake.setup({ readyTimeoutMs: 0 }), (error) => {
    assert.equal(failureLine(error), 'vm_guest_service_not_ready: bench-codex-management')
    return true
  })
  assert.equal(fake.state.admission, 'closed')
  assert.ok(!fake.state.admissionLog.includes('open'))
  // The VM this run started is still stopped.
  assert.equal(fake.actions.at(-1), 'stop vm')
})

test('a rerun on a prepared VM reports every step done and changes nothing', async (t) => {
  const fake = await world(t)
  await fake.setup({ plan: { keepRunning: true } })
  fake.actions.length = 0
  fake.output.length = 0
  await fake.setup({ plan: { keepRunning: true } })
  assert.deepEqual(fake.actions, [])
  // The current keeper is still closed and drained before later steps could change anything, and
  // reopened at the end.
  assert.equal(fake.state.fences, 1)
  assert.equal(fake.state.admission, 'open')
  const lines = fake.output.join('').split('\n')
  for (const name of [
    'VM size',
    'VM',
    'Pairing checks',
    'Images',
    'Turn keeper',
    'Runner image in the VM',
    'Pairing',
    'Browser policy',
    'Guest services',
  ]) {
    assert.ok(lines.includes(`${name}: already done`), name)
  }
  assert.ok(!lines.some((line) => line.startsWith('Operator key')))
})

test('a stopped VM smaller than the template is resized before it boots', async (t) => {
  const fake = await world(t)
  await fake.setup()
  fake.state.vmCpus = 2
  fake.state.vmMemoryGib = 2
  fake.actions.length = 0
  fake.output.length = 0
  await fake.setup()
  assert.deepEqual(fake.actions.slice(0, 2), ['edit vm --tty=false --cpus=4 --memory=4', 'boot vm'])
  assert.deepEqual([fake.state.vmCpus, fake.state.vmMemoryGib], [4, 4])
  assert.match(
    fake.output.join(''),
    /Resizing VM bench-agent-test from 2 CPUs, 2 GiB memory and a 20 GiB disk to 4 CPUs/,
  )
  // Rerun: nothing more to change.
  fake.actions.length = 0
  await fake.setup()
  assert.ok(!fake.actions.some((action) => action.startsWith('edit')), fake.actions.join())
})

test("a stopped VM's disk is grown to the template's, and a larger disk is kept", async (t) => {
  const fake = await world(t)
  await fake.setup()
  fake.state.vmDiskGib = 12
  fake.actions.length = 0
  await fake.setup()
  assert.deepEqual(fake.actions.slice(0, 2), ['edit vm --tty=false --disk=20', 'boot vm'])
  assert.equal(fake.state.vmDiskGib, 20)

  fake.state.vmDiskGib = 40
  fake.actions.length = 0
  await fake.setup()
  assert.ok(!fake.actions.some((action) => action.startsWith('edit')), fake.actions.join())
  assert.equal(fake.state.vmDiskGib, 40)
})

test('a running VM smaller than the template is left running, with how to resize it', async (t) => {
  const fake = await world(t)
  await fake.setup({ plan: { keepRunning: true } })
  fake.state.vmCpus = 2
  fake.state.vmMemoryGib = 2
  fake.actions.length = 0
  fake.output.length = 0
  await fake.setup({ plan: { keepRunning: true } })
  assert.deepEqual(fake.actions, [])
  const text = fake.output.join('')
  assert.match(text, /VM size: left as it is while the VM runs/)
  assert.match(
    text,
    /stop pnpm dev, run limactl stop bench-agent-test, then run pnpm vm:setup again/,
  )
  assert.match(text, /Guest services: already done/)
})

/** Writes a complete host pairing whose CA is `ca`. */
async function hostPairing(fake, ca = 'ca.pem from this pairing') {
  await mkdir(fake.plan.pair, { recursive: true })
  await writeFile(join(fake.plan.pair, 'ca.pem'), ca)
  await writeFile(join(fake.plan.pair, 'cert.pem'), 'cert')
  await writeFile(join(fake.plan.pair, 'key.pem'), 'key')
}

test('a pairing on one side only stops before anything is built, naming both and removing neither', async (t) => {
  for (const side of ['host', 'guest']) {
    await t.test(side, async (t) => {
      // A guest side needs an existing VM; a host side alone is refused before any VM is made.
      const fake = await world(
        t,
        side === 'guest' ? { guestDirExists: true, vmStatus: 'Stopped' } : {},
      )
      if (side === 'host') {
        await mkdir(fake.plan.pair, { recursive: true })
        await writeFile(join(fake.plan.pair, 'ca.pem'), 'kept')
      }
      await assert.rejects(fake.setup(), (error) => {
        assert.equal(error.code, 'vm_pairing_mismatch')
        assert.match(failureLine(error), new RegExp(`${fake.plan.pair} and bench-agent-test:`))
        return true
      })
      assert.deepEqual(fake.actions, side === 'host' ? [] : ['boot vm', 'stop vm'])
      if (side === 'host') {
        assert.equal(await readFile(join(fake.plan.pair, 'ca.pem'), 'utf8'), 'kept')
      } else {
        assert.equal(fake.state.guestDirExists, true)
      }
    })
  }
})

test('a pairing whose sides come from different pairings is refused', async (t) => {
  const fake = await world(t, {
    vmStatus: 'Stopped',
    guestPairing: true,
    sessions: true,
    guestCa: sha256('another pairing'),
  })
  await hostPairing(fake)
  await assert.rejects(fake.setup(), { code: 'vm_pairing_mismatch' })
  assert.deepEqual(fake.actions, ['boot vm', 'stop vm'])
})

test('a pairing sharing a CA but with a certificate or key from elsewhere is refused', async (t) => {
  for (const failure of [
    'host pairing invalid',
    'guest pairing invalid',
    'guest certificate from elsewhere',
  ]) {
    await t.test(failure, async (t) => {
      const fake = await world(t, {
        vmStatus: 'Stopped',
        guestPairing: true,
        sessions: true,
        guestCa: sha256('ca.pem from this pairing'),
        fail: new Set([failure]),
      })
      await hostPairing(fake)
      await assert.rejects(fake.setup(), { code: 'vm_pairing_mismatch' })
      assert.deepEqual(fake.actions, ['boot vm', 'stop vm'])
    })
  }
})

test('with no VM yet, a host pairing alone is refused before a VM is created', async (t) => {
  const pairing = await world(t)
  await hostPairing(pairing)
  await assert.rejects(pairing.setup(), { code: 'vm_pairing_mismatch' })
  assert.deepEqual(pairing.actions, [])
})

test('with no VM yet, a host operator key file left by an earlier setup is kept and does not stop setup', async (t) => {
  const fake = await world(t)
  await hostKey(fake, 'kept\n')
  const before = await keyFileSnapshot(fake.keyFile)
  await fake.setup()
  assert.deepEqual(fake.actions, FRESH_ORDER)
  assert.deepEqual(await keyFileSnapshot(fake.keyFile), before)
  assert.equal(fake.state.guestKey, null)
})

test('an operator key on one side only, empty, or different does not stop setup, and no key file changes', async (t) => {
  const cases = {
    'guest only': { host: null, guest: sha256('guest\n') },
    'host only': { host: 'host\n', guest: null },
    'empty guest key': { host: 'host\n', guest: '' },
    'empty host file': { host: '', guest: sha256('guest\n') },
    different: { host: 'host\n', guest: sha256('guest\n') },
  }
  for (const [name, keys] of Object.entries(cases)) {
    await t.test(name, async (t) => {
      const fake = await world(t, {
        vmStatus: 'Stopped',
        guestPairing: true,
        sessions: true,
        guestCa: sha256('ca.pem from this pairing'),
        guestKey: keys.guest,
      })
      await hostPairing(fake)
      if (keys.host !== null) {
        await writeFile(fake.keyFile, keys.host)
      }
      const before = await keyFileSnapshot(fake.keyFile)
      await fake.setup()
      assert.ok(fake.actions.includes('personal-claude.sh'))
      assert.ok(fake.actions.includes('personal-codex.sh'))
      assert.ok(!fake.actions.includes('operator-key.sh'))
      assert.equal(fake.state.guestKey, keys.guest)
      assert.deepEqual(await keyFileSnapshot(fake.keyFile), before)
    })
  }
})

test('a failed guest check stops the run rather than reading as absent', async (t) => {
  const fake = await world(t, { fail: new Set(['guest probe']) })
  await assert.rejects(fake.setup(), (error) => {
    assert.equal(failureLine(error), 'vm_setup_step_failed: Pairing checks')
    return true
  })
  assert.deepEqual(fake.actions, ['create vm', 'stop vm'])
})

test('a missing limactl or docker is refused before anything runs', async (t) => {
  for (const tool of ['limactl', 'docker']) {
    await t.test(tool, async (t) => {
      const fake = await world(t, { missingTools: [tool] })
      await assert.rejects(fake.setup(), (error) => {
        assert.equal(failureLine(error), `vm_setup_prerequisite_missing: ${tool}`)
        return true
      })
      assert.deepEqual(fake.actions, [])
    })
  }
})

test('a runner tag naming one of its base images is refused before anything runs', async (t) => {
  for (const image of [
    'bench-intake-app:dev',
    'bench-intake-personal-guest:dev',
    'docker.io/library/bench-intake-app:dev',
    'docker.io/bench-intake-personal-guest:dev',
  ]) {
    const fake = await world(t)
    await assert.rejects(fake.setup({ plan: { image } }), { code: 'vm_runner_image_name_reserved' })
    assert.deepEqual(fake.actions, [], image)
  }
  // Without a tag, saving it would export every tag of the repository.
  for (const image of [
    'bench-intake-runner',
    'localhost:5000/bench-intake-runner',
    'runner@sha256:abc',
  ]) {
    const fake = await world(t)
    await assert.rejects(fake.setup({ plan: { image } }), { code: 'vm_runner_image_tag_required' })
    assert.deepEqual(fake.actions, [], image)
  }
})

test('an image with the current digest but built for another role is not taken as the runner', async (t) => {
  const fake = await world(t)
  await fake.setup({ plan: { keepRunning: true } })
  fake.state.localRole = 'app'
  fake.state.guestLabel = 'old'
  fake.actions.length = 0
  await fake.setup({ plan: { keepRunning: true } })
  assert.deepEqual(fake.actions.slice(0, 3), ['build app', 'build guest', 'build runner'])
})

test('a failed step stops the run naming it, runs no later step, and stops a VM it started', async (t) => {
  const fake = await world(t, { fail: new Set(['personal-claude.sh']) })
  await assert.rejects(fake.setup(), (error) => {
    assert.equal(failureLine(error), 'vm_guest_service_provision_failed: claude')
    return true
  })
  assert.ok(!fake.actions.includes('personal-codex.sh'))
  assert.equal(fake.actions.at(-1), 'stop vm')

  const build = await world(t, { fail: new Set(['build guest']) })
  await assert.rejects(build.setup(), (error) => {
    assert.equal(failureLine(error), 'vm_setup_step_failed: Images')
    return true
  })
  assert.deepEqual(build.actions, ['create vm', 'build app', 'build guest', 'stop vm'])
})

test('a service that dies after a successful provisioning command fails the run naming it', async (t) => {
  const fake = await world(t, { fail: new Set(['dies bench-codex-management']) })
  await assert.rejects(fake.setup(), (error) => {
    assert.equal(failureLine(error), 'vm_guest_service_start_failed: bench-codex-management')
    return true
  })
  assert.ok(!fake.output.join('').includes('is ready'))
})

test('a service in restart backoff is not taken as running', async (t) => {
  const fake = await world(t, { fail: new Set(['restarts bench-claude-management']) })
  await assert.rejects(fake.setup(), (error) => {
    assert.equal(failureLine(error), 'vm_guest_service_start_failed: bench-claude-management')
    return true
  })
})

test("a build's base images carry tags of its own, removed once the runner is built", async (t) => {
  const fake = await world(t)
  await fake.setup({ plan: { keepRunning: true } })
  assert.deepEqual(fake.state.tags, {})
  // The runner alone shows the build is current; there are no base images left to check.
  fake.actions.length = 0
  await fake.setup({ plan: { keepRunning: true } })
  assert.ok(!fake.actions.some((action) => action.startsWith('build')))
})

test('the load carries the image this run built, even when the runner tag moves meanwhile', async (t) => {
  for (const run of ['setup', 'refresh']) {
    const fake = await prepared(t)
    fake.state.guestLabel = 'old'
    fake.state.localLabel = 'old'
    const exec = fake.exec
    fake.exec = async (command, args, options) => {
      const output = await exec(command, args, options)
      if (command === 'docker' && args.includes('personal')) {
        // Another checkout's build takes the tag as soon as this one has made its image.
        fake.state.localImageId = 'sha256:other-checkout'
        fake.state.localLabel = 'other'
      }
      return output
    }
    fake.actions.length = 0
    await (run === 'setup' ? fake.setup({ plan: { keepRunning: true } }) : fake.refresh())
    assert.ok(fake.actions.includes('load runner'), run)
    assert.equal(fake.state.guestLabel, await DIGEST, run)
    assert.deepEqual(fake.state.tags, {}, `${run}: no build or transfer tag is left`)
  }
})

test('the load carries the current image found locally, even when the runner tag moves meanwhile', async (t) => {
  for (const run of ['setup', 'refresh']) {
    const fake = await prepared(t)
    fake.state.guestLabel = 'old'
    const exec = fake.exec
    let moved = false
    fake.exec = async (command, args, options) => {
      const output = await exec(command, args, options)
      const labels = args[1] === 'inspect' && args[3] !== '{{.Id}}'
      if (command === 'docker' && labels && !moved) {
        // Another checkout's build takes the tag, and the image goes with its last tag.
        moved = true
        const old = fake.state.localImageId
        fake.state.localImageId = 'sha256:other-checkout'
        fake.state.localLabel = 'other'
        if (!Object.values(fake.state.tags).includes(old)) {
          delete fake.state.localImages[old]
        }
      }
      return output
    }
    fake.actions.length = 0
    await (run === 'setup' ? fake.setup({ plan: { keepRunning: true } }) : fake.refresh())
    assert.ok(!fake.actions.some((action) => action.startsWith('build')), run)
    assert.ok(fake.actions.includes('load runner'), run)
    assert.equal(fake.state.guestLabel, await DIGEST, run)
    assert.deepEqual(fake.state.tags, {}, `${run}: no pin or transfer tag is left`)
  }
})

test('a pin whose command failed after making the tag is still removed', async (t) => {
  const fake = await world(t)
  fake.state.localLabel = await DIGEST
  const exec = fake.exec
  fake.exec = async (command, args, options) => {
    const output = await exec(command, args, options)
    if (command === 'docker' && args[1] === 'tag' && args[3].includes(':pin-')) {
      throw new Error('command_timed_out')
    }
    return output
  }
  await fake.setup({ plan: { keepRunning: true } })
  assert.deepEqual(fake.state.tags, {})
})

test("the early build's runner is held until the refresh has loaded it, then released", async (t) => {
  const fake = await prepared(t)
  fake.state.guestLabel = 'old'
  fake.state.localLabel = 'old'
  const exec = fake.exec
  fake.exec = async (command, args, options) => {
    const output = await exec(command, args, options)
    if (command === 'docker' && args.includes('personal')) {
      // Another checkout's build takes the runner tag as soon as this one has made its image.
      fake.state.localImageId = 'sha256:other-checkout'
      fake.state.localLabel = 'other'
    }
    return output
  }
  const build = startLocalBuild({
    plan: fake.plan,
    repository: REPOSITORY,
    exec: (...args) => fake.exec(...args),
    write: { out: () => {}, err: () => {} },
    digestOf,
  })
  assert.match((await build.result).runner, /^bench-intake-runner-transfer:build-/)
  fake.actions.length = 0
  assert.equal(await fake.refresh({ localBuild: build.result }), true)
  assert.ok(!fake.actions.some((action) => action.startsWith('build')))
  assert.equal(fake.state.guestLabel, await DIGEST)
  await build.release()
  assert.deepEqual(fake.state.tags, {})
})

test('a container of the same name from another installation is neither reused nor replaced', async (t) => {
  const fake = await world(t)
  await fake.setup({ plan: { keepRunning: true } })
  fake.state.containers['bench-claude-egress'].mounts = ['/home/dev/other-install/egress']
  fake.actions.length = 0
  await assert.rejects(fake.setup({ plan: { keepRunning: true } }), (error) => {
    assert.equal(failureLine(error), 'vm_guest_service_conflict: bench-claude-egress')
    return true
  })
  assert.deepEqual(fake.actions, [])
})

test('the VM is stopped only when this run started it and it is not kept', async (t) => {
  const running = await world(t, { vmStatus: 'Running' })
  await running.setup()
  assert.ok(!running.actions.includes('stop vm'))

  const kept = await world(t)
  await kept.setup({ plan: { keepRunning: true } })
  assert.ok(!kept.actions.includes('stop vm'))

  const stopped = await world(t, { vmStatus: 'Stopped' })
  await stopped.setup()
  assert.equal(stopped.actions[0], 'boot vm')
  assert.equal(stopped.actions.at(-1), 'stop vm')
})

test('a failed VM stop fails the run, and the ready message is not printed', async (t) => {
  const fake = await world(t, { fail: new Set(['stop vm']) })
  await assert.rejects(fake.setup(), (error) => {
    assert.equal(failureLine(error), 'vm_stop_failed: bench-agent-test')
    return true
  })
  assert.ok(!fake.output.join('').includes('is ready'))
})

test('a cancelled run stops before the next step and still stops the VM it started', async (t) => {
  const fake = await world(t)
  const cancel = new AbortController()
  // Cancelled while the images build, as a Ctrl-C would be.
  const record = fake.actions.push.bind(fake.actions)
  fake.actions.push = (action) => {
    const length = record(action)
    if (action === 'build runner') {
      cancel.abort()
    }
    return length
  }
  await assert.rejects(fake.setup({ signal: cancel.signal }), { code: 'vm_setup_cancelled' })
  assert.ok(!fake.actions.includes('load runner'))
  assert.equal(fake.actions.at(-1), 'stop vm')
})

test('another app port or the tailnet does not by itself reprovision the guest services', async (t) => {
  const fake = await world(t)
  await fake.setup({ plan: { keepRunning: true } })
  await hostKey(fake, 'kept\n')
  const key = await keyFileSnapshot(fake.keyFile)
  fake.actions.length = 0
  // What used to set the management services' origin.
  const env = { ...process.env, INTAKE_DEV_PORT: '4400', INTAKE_DEV_TAILSCALE: '1' }
  await fake.setup({ plan: { keepRunning: true }, env })
  assert.deepEqual(fake.actions, [])
  assert.equal(await fake.refresh({ env }), false)
  assert.deepEqual(fake.actions, [])
  assert.deepEqual(await keyFileSnapshot(fake.keyFile), key)
})

test('a stopped guest service is started and confirmed; a failed start names the service', async (t) => {
  const fake = await world(t)
  await fake.setup({ plan: { keepRunning: true } })
  fake.state.containers['bench-claude-management'].running = false
  fake.actions.length = 0
  await fake.setup({ plan: { keepRunning: true } })
  assert.deepEqual(fake.actions, ['start bench-claude-management'])

  fake.state.containers['bench-codex-egress'].running = false
  fake.state.fail.add('start bench-codex-egress')
  await assert.rejects(fake.setup({ plan: { keepRunning: true } }), (error) => {
    assert.equal(failureLine(error), 'vm_guest_service_start_failed: bench-codex-egress')
    return true
  })
})

test("the retired document reader is removed only when it is this installation's", async (t) => {
  const fake = await world(t)
  await fake.setup({ plan: { keepRunning: true } })
  const reader = (mount) => ({
    image: 'sha256:reader',
    running: true,
    mounts: [mount],
  })
  fake.state.containers['bench-public-reader'] = reader('/home/dev/other-install/web')
  fake.actions.length = 0
  await fake.setup({ plan: { keepRunning: true } })
  assert.deepEqual(fake.actions, [])

  // No mounts is no evidence: an unrelated container of that name stays.
  fake.state.containers['bench-public-reader'] = { ...reader('unused'), mounts: [] }
  await fake.setup({ plan: { keepRunning: true } })
  assert.deepEqual(fake.actions, [])

  fake.state.containers['bench-public-reader'] = reader(`${GUEST_DIR}/web`)
  await fake.setup({ plan: { keepRunning: true } })
  assert.deepEqual(fake.actions, ['remove bench-public-reader'])
})

/** A prepared VM, for the `pnpm dev` refresh. */
async function prepared(t) {
  const fake = await world(t)
  await fake.setup({ plan: { keepRunning: true } })
  fake.actions.length = 0
  fake.output.length = 0
  return fake
}

test('a current runner image, services and policy refresh nothing', async (t) => {
  const fake = await prepared(t)
  assert.equal(await fake.refresh(), false)
  assert.deepEqual(fake.actions, [])
})

test('a refresh that reuses running services still waits for their credential import', async (t) => {
  const fake = await prepared(t)
  fake.state.admissionLog.length = 0
  fake.state.importingProbes = { 'bench-codex-management': 1 }
  assert.equal(await fake.refresh(), false)
  assert.deepEqual(fake.state.admissionLog, [
    'ready bench-claude-management',
    'not ready bench-codex-management',
    'ready bench-codex-management',
  ])

  fake.state.fail.add('never ready bench-claude-management')
  await assert.rejects(fake.refresh({ readyTimeoutMs: 0 }), (error) => {
    assert.equal(failureLine(error), 'vm_guest_service_not_ready: bench-claude-management')
    return true
  })
  assert.deepEqual(fake.actions, [])
})

test('a refresh that reprovisions the services waits for the new processes to import', async (t) => {
  const fake = await prepared(t)
  fake.state.guestLabel = 'old'
  fake.state.fail.add('never ready bench-claude-management')
  await assert.rejects(fake.refresh({ readyTimeoutMs: 0 }), (error) => {
    assert.equal(failureLine(error), 'vm_guest_service_not_ready: bench-claude-management')
    return true
  })
  // Reprovisioned under a closed keeper, which stays closed.
  assert.ok(fake.actions.includes('personal-claude.sh'))
  assert.equal(fake.state.admission, 'closed')
})

test("pnpm dev's reopen checks the running management processes again, and stays closed if one isn't ready", async (t) => {
  const fake = await prepared(t)
  fake.state.admission = 'closed'
  fake.state.admissionLog.length = 0
  fake.state.fail.add('never ready bench-codex-management')
  await assert.rejects(
    openTurnAdmission(fake.plan, {
      installClaim: fake.state.installClaim,
      exec: fake.exec,
      readyTimeoutMs: 0,
      readyPollMs: 0,
    }),
    { code: 'vm_guest_service_not_ready', detail: 'bench-codex-management' },
  )
  assert.equal(fake.state.admission, 'closed')

  fake.state.fail.delete('never ready bench-codex-management')
  fake.state.admissionLog.length = 0
  await openTurnAdmission(fake.plan, {
    installClaim: fake.state.installClaim,
    exec: fake.exec,
    readyPollMs: 0,
  })
  assert.deepEqual(fake.state.admissionLog, [
    'ready bench-claude-management',
    'ready bench-codex-management',
    'open',
  ])
  assert.equal(fake.state.admission, 'open')
})

test('a stale guest image is rebuilt, loaded and its services restarted, and says so', async (t) => {
  const fake = await prepared(t)
  fake.state.guestLabel = 'old'
  fake.state.localLabel = 'old'
  assert.equal(await fake.refresh(), true)
  assert.deepEqual(fake.actions, [
    'turn-keeper.sh',
    'build app',
    'build guest',
    'build runner',
    'load runner',
    'personal-claude.sh',
    'personal-codex.sh',
    // The image the services ran before is no longer used.
    'prune 1 runner images',
  ])
  assert.deepEqual([...fake.state.guestImages], [fake.state.guestImageId])
  assert.match(fake.output.join(''), /Refreshing the runner image/)
  assert.match(fake.output.join(''), /Removed superseded runner images from VM bench-agent-test/)
})

/** A guest holding two older runner images, one of them only by two stopped turn containers. */
function leftoverTurns(fake) {
  const current = fake.state.guestImageId
  fake.state.guestImages.add('sha256:older')
  fake.state.guestImages.add('sha256:oldest')
  fake.state.turns = {
    [`bench-tool-${RUN}`]: { image: 'sha256:older', running: false },
    [`bench-tool-${RUN}-egress`]: { image: 'sha256:older', running: false },
    [`bench-tool-${OTHER_RUN}`]: { image: current, running: true },
    // A container someone else named like a turn's is not one.
    'bench-tool-debug': { image: current, running: false },
    // A relay that outlived the VM started this turn after the boot.
    [`bench-tool-${LATE_RUN}`]: { image: current, running: false, created: AFTER_BOOT },
  }
  return current
}

test('after its own boot, a refresh first removes turns a stopped VM left, and images only they held', async (t) => {
  const fake = await prepared(t)
  const current = leftoverTurns(fake)
  assert.equal(await fake.refresh({ freshBoot: true }), false)
  assert.deepEqual(fake.actions, [
    `keeper sweeps bench-tool-${RUN} bench-tool-${RUN}-egress`,
    'prune 2 runner images',
  ])
  assert.deepEqual(Object.keys(fake.state.turns), [
    `bench-tool-${OTHER_RUN}`,
    'bench-tool-debug',
    `bench-tool-${LATE_RUN}`,
  ])
  assert.deepEqual([...fake.state.guestImages], [current])
})

test('a fresh boot replaces a keeper without sweep support before reclaiming turns', async (t) => {
  const fake = await prepared(t)
  const current = leftoverTurns(fake)
  fake.state.keeper = { ...fake.state.keeper, marker: 'f'.repeat(64), noSweep: true }
  assert.equal(await fake.refresh({ freshBoot: true }), true)
  assert.deepEqual(fake.actions, [
    'turn-keeper.sh',
    `keeper sweeps bench-tool-${RUN} bench-tool-${RUN}-egress`,
    'prune 2 runner images',
  ])
  assert.deepEqual([...fake.state.guestImages], [current])
})

test('a start cancelled while listing leftover turns removes nothing and is not a reclaim failure', async (t) => {
  const fake = await prepared(t)
  leftoverTurns(fake)
  const cancel = new AbortController()
  const exec = fake.exec
  const execAndCancel = async (command, args, options) => {
    const output = await exec(command, args, options)
    if (args.includes('ps')) {
      cancel.abort(new Error('cancelled'))
    }
    return output
  }
  await assert.rejects(
    refreshRunner({
      checkRelays: () => {},
      digestOf,
      plan: fake.plan,
      guestDir: GUEST_DIR,
      repository: REPOSITORY,
      exec: execAndCancel,
      write: { out: () => {}, err: () => {} },
      settleMs: 0,
      freshBoot: true,
      signal: cancel.signal,
    }),
    { message: 'cancelled' },
  )
  assert.deepEqual(fake.actions, [])
})

test('on a VM that was already running, turn containers are left, which another relay may own', async (t) => {
  const fake = await prepared(t)
  leftoverTurns(fake)
  await fake.refresh()
  assert.deepEqual(fake.actions, ['prune 1 runner images'])
  assert.deepEqual(Object.keys(fake.state.turns).length, 5)
  assert.ok(fake.state.guestImages.has('sha256:older'))
})

test('a refresh cancelled while it installs the browser policy changes no service', async (t) => {
  const fake = await prepared(t)
  fake.state.policyHash = null
  fake.state.containers['bench-codex-management'].image = 'sha256:old'
  const cancel = new AbortController()
  const exec = fake.exec
  const execAndCancel = async (command, args, options) => {
    const output = await exec(command, args, options)
    if (command === 'bash' && args[0].endsWith('browser-policy.sh')) {
      cancel.abort(new Error('cancelled'))
    }
    return output
  }
  await assert.rejects(
    refreshRunner({
      checkRelays: () => {},
      digestOf,
      plan: fake.plan,
      guestDir: GUEST_DIR,
      repository: REPOSITORY,
      exec: execAndCancel,
      write: { out: () => {}, err: () => {} },
      settleMs: 0,
      signal: cancel.signal,
    }),
    { message: 'cancelled' },
  )
  assert.deepEqual(fake.actions, ['turn-keeper.sh', 'browser-policy.sh'])
})

test('a refresh cancelled during its build loads and reprovisions nothing', async (t) => {
  const fake = await prepared(t)
  fake.state.guestLabel = 'old'
  fake.state.localLabel = 'old'
  const cancel = new AbortController()
  const exec = fake.exec
  const execAndCancel = async (command, args, options) => {
    if (command === 'docker' && args.includes('personal')) {
      assert.equal(options.signal, cancel.signal, 'the build gets the startup signal')
      cancel.abort(new Error('cancelled'))
    }
    return exec(command, args, options)
  }
  await assert.rejects(
    refreshRunner({
      checkRelays: () => {},
      digestOf,
      plan: fake.plan,
      guestDir: GUEST_DIR,
      repository: REPOSITORY,
      exec: execAndCancel,
      write: { out: () => {}, err: () => {} },
      settleMs: 0,
      signal: cancel.signal,
    }),
    { message: 'cancelled' },
  )
  assert.ok(!fake.actions.includes('load runner'))
  assert.ok(!fake.actions.some((action) => action.startsWith('personal-')))
})

test('a guest that runs out of disk during a load fails as vm_disk_full, saying what to do', async (t) => {
  for (const run of ['refresh', 'setup']) {
    await t.test(run, async (t) => {
      const fake = await prepared(t)
      fake.state.guestLabel = 'old'
      fake.state.fail.add('guest disk full')
      await assert.rejects(fake[run](), (error) => {
        assert.equal(error.code, 'vm_disk_full')
        assert.equal(
          failureLine(error),
          'vm_disk_full: VM bench-agent-test ran out of disk space loading bench-intake-runner:personal-test; free space in it, or stop pnpm dev, then run limactl stop bench-agent-test and limactl edit --disk=<GiB> bench-agent-test',
        )
        return true
      })
      assert.ok(!fake.actions.some((action) => action.startsWith('personal-')))
    })
  }
})

test('a host that runs out of space exporting the image is not taken for a full guest', async (t) => {
  const fake = await prepared(t)
  fake.state.guestLabel = 'old'
  fake.state.fail.add('host disk full')
  await assert.rejects(fake.refresh(), { code: 'vm_runner_image_refresh_failed' })
})

test('a failed image reclaim is reported and the refresh goes on', async (t) => {
  const fake = await prepared(t)
  fake.state.guestLabel = 'old'
  fake.state.fail.add('prune')
  const errors = []
  assert.equal(
    await refreshRunner({
      checkRelays: () => {},
      digestOf,
      plan: fake.plan,
      guestDir: GUEST_DIR,
      repository: REPOSITORY,
      exec: fake.exec,
      write: { out: () => {}, err: (text) => errors.push(text) },
      settleMs: 0,
    }),
    true,
  )
  assert.ok(fake.actions.includes('load runner'))
  assert.match(errors.join(''), /Could not remove superseded runner images/)
})

test('setup removes replaced runner images but leaves turn containers to pnpm dev', async (t) => {
  const fake = await world(t)
  await fake.setup({ plan: { keepRunning: true } })
  const first = fake.state.guestImageId
  fake.state.turns = { [`bench-tool-${RUN}`]: { image: first, running: false } }
  fake.state.guestLabel = 'old'
  fake.actions.length = 0
  await fake.setup({ plan: { keepRunning: true } })
  assert.ok(fake.actions.includes('load runner'))
  assert.ok(!fake.actions.some((action) => action.startsWith('keeper sweeps')))
  // The turn container still holds the first image, so it stays.
  assert.ok(fake.state.guestImages.has(first))
  assert.deepEqual(Object.keys(fake.state.turns), [`bench-tool-${RUN}`])
})

test('a current local image is loaded without a build', async (t) => {
  const fake = await prepared(t)
  fake.state.guestLabel = 'old'
  await fake.refresh()
  assert.deepEqual(fake.actions.slice(0, 2), ['turn-keeper.sh', 'load runner'])
})

test('services left on an old image by an earlier failed refresh are reprovisioned without a build', async (t) => {
  const fake = await prepared(t)
  fake.state.guestImages.add('sha256:old')
  fake.state.containers['bench-codex-management'].image = 'sha256:old'
  assert.equal(await fake.refresh(), true)
  // The earlier run's load is current; the image the services left is removed now.
  assert.deepEqual(fake.actions, ['turn-keeper.sh', 'personal-codex.sh', 'prune 1 runner images'])
  assert.ok(!fake.state.guestImages.has('sha256:old'))
})

test('a failed rebuild or load is vm_runner_image_refresh_failed, with no service provisioned', async (t) => {
  for (const failing of ['build runner', 'load runner']) {
    await t.test(failing, async (t) => {
      const fake = await prepared(t)
      fake.state.guestLabel = 'old'
      if (failing === 'build runner') {
        fake.state.localLabel = 'old'
      }
      fake.state.fail.add(failing)
      await assert.rejects(fake.refresh(), { code: 'vm_runner_image_refresh_failed' })
      assert.ok(!fake.actions.some((action) => action.startsWith('personal-')))
    })
  }
})

test('a stale image is refreshed with a missing or mismatched operator key, and no key file changes', async (t) => {
  const cases = {
    'host missing': { host: null, guest: sha256('guest\n') },
    'host different': { host: 'different\n', guest: sha256('guest\n') },
    'both missing': { host: null, guest: null },
  }
  for (const [name, keys] of Object.entries(cases)) {
    await t.test(name, async (t) => {
      const fake = await prepared(t)
      fake.state.guestKey = keys.guest
      if (keys.host !== null) {
        await hostKey(fake, keys.host)
      }
      const before = await keyFileSnapshot(fake.keyFile)
      fake.state.guestLabel = 'old'
      assert.equal(await fake.refresh(), true)
      assert.ok(fake.actions.includes('load runner'))
      assert.ok(fake.actions.includes('personal-claude.sh'))
      assert.ok(fake.actions.includes('personal-codex.sh'))
      assert.ok(!fake.actions.includes('operator-key.sh'))
      assert.equal(fake.state.guestKey, keys.guest)
      assert.deepEqual(await keyFileSnapshot(fake.keyFile), before)
    })
  }
})

test('a refresh refuses a pairing that does not match its guest', async (t) => {
  const fake = await prepared(t)
  fake.state.guestCa = sha256('another pairing')
  await assert.rejects(fake.refresh(), { code: 'vm_pairing_mismatch' })
  assert.deepEqual(fake.actions, [])
})

test('a missing or changed browser policy is reinstalled when tools are on, and a failure is named', async (t) => {
  const fake = await prepared(t)
  fake.state.policyHash = 'changed'
  assert.equal(await fake.refresh(), true)
  assert.deepEqual(fake.actions, ['turn-keeper.sh', 'browser-policy.sh'])

  fake.state.policyHash = null
  fake.actions.length = 0
  assert.equal(await fake.refresh({ plan: { tools: false } }), false)
  assert.deepEqual(fake.actions, [])

  fake.state.fail.add('browser-policy.sh')
  await assert.rejects(fake.refresh(), (error) => {
    assert.equal(
      failureLine(error),
      `vm_setup_step_failed: browser policy in bench-agent-test:${GUEST_DIR}`,
    )
    return true
  })
})

test('a missing or older guest memory setup is reapplied by the refresh, and a failure is named', async (t) => {
  const fake = await prepared(t)
  fake.state.memoryHash = 'older script'
  assert.equal(await fake.refresh(), true)
  assert.deepEqual(fake.actions, ['turn-keeper.sh', 'guest-memory.sh'])

  fake.actions.length = 0
  fake.state.memoryHash = null
  fake.state.fail.add('guest-memory.sh')
  await assert.rejects(fake.refresh(), (error) => {
    assert.equal(failureLine(error), 'vm_setup_step_failed: guest memory in bench-agent-test')
    return true
  })
  // A failed run leaves the setup unrecorded, so the next refresh tries again.
  assert.equal(fake.state.memoryHash, null)
})

test('a stopped guest service is started by the refresh', async (t) => {
  const fake = await prepared(t)
  fake.state.containers['bench-codex-egress'].running = false
  assert.equal(await fake.refresh(), true)
  assert.deepEqual(fake.actions, ['turn-keeper.sh', 'start bench-codex-egress'])
})

test('an unmanaged VM with a stale local image gets a warning naming pnpm vm:setup', async (t) => {
  const fake = await prepared(t)
  const plan = fake.plan
  assert.equal(
    await staleImageWarning({ plan, repository: REPOSITORY, exec: fake.exec, digestOf }),
    null,
  )
  fake.state.localLabel = 'old'
  assert.match(
    await staleImageWarning({ plan, repository: REPOSITORY, exec: fake.exec, digestOf }),
    /pnpm vm:setup/,
  )
  assert.deepEqual(fake.actions, [])
})

const LAUNCH_PLAN = { name: 'bench-agent-test', image: 'bench-intake-runner:personal-test' }

/** The launcher's VM side with recorded steps; `refresh` decides what the refresh does. */
function launcherSteps(refresh, { build = async () => ({}) } = {}) {
  const order = []
  const steps = {
    startBuild: () => {
      order.push('build started')
      const result = build().finally(() => order.push('build settled'))
      return { result, cancel: () => order.push('build cancelled') }
    },
    ensureRunning: async (_plan, { onBoot }) => {
      onBoot()
      order.push('boot')
      return true
    },
    guestDirectory: async () => {
      order.push('guest directory')
      return GUEST_DIR
    },
    refresh: async (options) => {
      order.push('refresh')
      return refresh(options)
    },
    startChildren: (plan) => {
      order.push(`relays in ${plan.guestDir}`)
      return []
    },
    confirmChildren: async () => {
      order.push('confirm')
    },
    serialise: () => {
      order.push('serialise')
      return () => {}
    },
    openAdmission: async () => {
      order.push('open')
    },
  }
  return { order, steps }
}

test('a reserved runner tag is refused before any build or boot', async () => {
  const { order, steps } = launcherSteps(async () => true)
  for (const image of ['bench-intake-app:dev', 'docker.io/library/bench-intake-app:dev']) {
    await assert.rejects(startManagedVm({ ...LAUNCH_PLAN, image }, { steps, onBoot: () => {} }), {
      code: 'vm_runner_image_name_reserved',
    })
  }
  assert.deepEqual(order, [])
})

test('the refresh is told whether this run booted the VM', async () => {
  for (const booted of [true, false]) {
    const seen = []
    const { steps } = launcherSteps(async ({ freshBoot }) => seen.push(freshBoot))
    if (!booted) {
      steps.ensureRunning = async () => false
    }
    await (
      await startManagedVm(LAUNCH_PLAN, { steps, onBoot: () => {} })
    ).confirmed
    assert.deepEqual(seen, [booted])
  }
})

test('pnpm dev refreshes the runner before starting any relay', async () => {
  const { order, steps } = launcherSteps(async () => true)
  let refreshed = false
  const vm = await startManagedVm(LAUNCH_PLAN, {
    steps,
    onBoot: () => {},
    onRefreshed: () => (refreshed = true),
  })
  await vm.confirmed
  assert.deepEqual(order, [
    'serialise',
    'build started',
    'boot',
    'build settled',
    'guest directory',
    'refresh',
    'build cancelled',
    `relays in ${GUEST_DIR}`,
    'confirm',
    'open',
  ])
  assert.equal(refreshed, true)
})

test('the local build runs while the VM boots, and the refresh waits for it', async () => {
  let finishBuild
  const building = new Promise((resolve) => {
    finishBuild = resolve
  })
  const { order, steps } = launcherSteps(
    async ({ localBuild }) => {
      order.push('refresh waits')
      assert.deepEqual(await localBuild, { built: true })
      return true
    },
    { build: () => building },
  )
  const started = startManagedVm(LAUNCH_PLAN, { steps, onBoot: () => {} })
  await new Promise((resolve) => setImmediate(resolve))
  // The VM booted while the build is still going.
  assert.deepEqual(order.slice(0, 3), ['serialise', 'build started', 'boot'])
  assert.ok(!order.includes('build settled'))
  finishBuild({ built: true })
  await (
    await started
  ).confirmed
  assert.ok(order.indexOf('build settled') > order.indexOf('refresh waits'))
})

test('a failed boot stops the local build and waits for it before failing', async () => {
  let finishBuild
  const { order, steps } = launcherSteps(async () => true, {
    build: () =>
      new Promise((resolve) => {
        finishBuild = resolve
      }),
  })
  steps.ensureRunning = async () => {
    order.push('boot failed')
    throw new Error('boot_failed')
  }
  const started = startManagedVm(LAUNCH_PLAN, { steps, onBoot: () => {} })
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(order, ['serialise', 'build started', 'boot failed', 'build cancelled'])
  finishBuild({})
  await assert.rejects(started, { message: 'boot_failed' })
  assert.equal(order.at(-1), 'build settled')
})

test('a failed refresh starts no relay, and the boot is already recorded for shutdown', async () => {
  const { order, steps } = launcherSteps(async () => {
    const { VmSetupError } = require('../dev/vm-setup.cjs')
    throw new VmSetupError('vm_runner_image_refresh_failed', 'bench-intake-runner:personal')
  })
  let booted = false
  await assert.rejects(startManagedVm(LAUNCH_PLAN, { steps, onBoot: () => (booted = true) }), {
    code: 'vm_runner_image_refresh_failed',
  })
  assert.deepEqual(order, [
    'serialise',
    'build started',
    'boot',
    'build settled',
    'guest directory',
    'refresh',
    'build cancelled',
  ])
  assert.equal(booted, true)
})

test('Lima and Docker commands get the settings that select the Docker engine, and nothing else', () => {
  const env = hostToolEnv({
    PATH: '/usr/bin',
    HOME: '/home/dev',
    DOCKER_HOST: 'unix:///run/other.sock',
    DOCKER_CONTEXT: 'bench',
    DOCKER_CONFIG: '/home/dev/.docker-bench',
    LIMA_HOME: '/home/dev/.lima-bench',
    INTAKE_DEV_PORT: '4330',
    AWS_SECRET_ACCESS_KEY: 'not passed',
  })
  assert.deepEqual(env, {
    PATH: '/usr/bin',
    HOME: '/home/dev',
    DOCKER_HOST: 'unix:///run/other.sock',
    DOCKER_CONTEXT: 'bench',
    DOCKER_CONFIG: '/home/dev/.docker-bench',
    LIMA_HOME: '/home/dev/.lima-bench',
  })
})

test('a restored pairing without its session storage gets it back, pairing untouched', async (t) => {
  const fake = await world(t)
  await fake.setup({ plan: { keepRunning: true } })
  fake.state.sessions = false
  fake.actions.length = 0
  await fake.setup({ plan: { keepRunning: true } })
  assert.deepEqual(fake.actions, ['create sessions'])
  assert.equal(await readFile(join(fake.plan.pair, 'ca.pem'), 'utf8'), 'ca.pem from this pairing')
})

test('a service whose mounts differ from what its script makes is reprovisioned', async (t) => {
  const fake = await world(t)
  await fake.setup({ plan: { keepRunning: true } })
  fake.state.containers['bench-claude-egress'].mounts = [`${GUEST_DIR}/other-egress`]
  fake.actions.length = 0
  await fake.setup({ plan: { keepRunning: true } })
  assert.deepEqual(fake.actions, ['personal-claude.sh'])
})

test('management containers from before the status endpoint are reprovisioned', async (t) => {
  const fake = await world(t)
  await fake.setup({ plan: { keepRunning: true } })
  for (const name of MANAGEMENT) {
    const container = fake.state.containers[name]
    container.mounts = container.mounts.filter((mount) => mount !== `${GUEST_DIR}/guest`)
  }
  fake.actions.length = 0
  await fake.setup({ plan: { keepRunning: true } })
  assert.deepEqual(fake.actions, ['personal-claude.sh', 'personal-codex.sh'])
})

test('management containers that mount the operator key directory are reprovisioned without it', async (t) => {
  const fake = await world(t, { guestKey: sha256('guest\n') })
  await fake.setup({ plan: { keepRunning: true } })
  for (const name of MANAGEMENT) {
    fake.state.containers[name].mounts.push(`${GUEST_DIR}/operator`)
  }
  fake.actions.length = 0
  await fake.setup({ plan: { keepRunning: true } })
  assert.deepEqual(fake.actions, ['personal-claude.sh', 'personal-codex.sh'])
  for (const name of MANAGEMENT) {
    assert.ok(!fake.state.containers[name].mounts.includes(`${GUEST_DIR}/operator`))
  }
  assert.equal(fake.state.guestKey, sha256('guest\n'))
})

test("a service container with no mounts is not taken as this installation's", async (t) => {
  const fake = await world(t)
  await fake.setup({ plan: { keepRunning: true } })
  fake.state.containers['bench-codex-egress'].mounts = []
  fake.actions.length = 0
  await assert.rejects(fake.setup({ plan: { keepRunning: true } }), (error) => {
    assert.equal(failureLine(error), 'vm_guest_service_conflict: bench-codex-egress')
    return true
  })
  assert.deepEqual(fake.actions, [])
})

test('a failed first VM lookup is reported as the VM step', async (t) => {
  const fake = await world(t, { fail: new Set(['list vms']) })
  await assert.rejects(fake.setup(), (error) => {
    assert.equal(failureLine(error), 'vm_setup_step_failed: VM')
    return true
  })
  assert.deepEqual(fake.actions, [])
})

test('the guest moves the runner tag only after a load that reported no error, and drops the transfer tag', async (t) => {
  const bin = await mkdtemp(join(tmpdir(), 'guest-load-'))
  t.after(() => rm(bin, { recursive: true, force: true }))
  // A stand-in for `sudo docker`: logs each command, and loads as LOAD_OUT and LOAD_STATUS say.
  await writeFile(
    join(bin, 'sudo'),
    [
      '#!/bin/sh',
      'echo "$*" >> "$LOG"',
      'shift',
      'case "$1 $2" in',
      '  "load ") cat >/dev/null; printf "%s\\n" "$LOAD_OUT"; exit "$LOAD_STATUS" ;;',
      '  "image ls") [ -f "$LOG.removed" ] || echo abc123 ;;',
      '  "image rm") touch "$LOG.removed" ;;',
      'esac',
    ].join('\n'),
  )
  await chmod(join(bin, 'sudo'), 0o755)
  const run = async (name, out, status) => {
    const log = join(bin, `${name}.log`)
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, LOG: log }
    Object.assign(env, { LOAD_OUT: out, LOAD_STATUS: String(status) })
    const code = await new Promise((done) => {
      const child = execFile('sh', ['-c', GUEST_LOAD, 'sh', 'transfer:1', 'runner:dev'], { env })
      child.stdin.end('archive')
      child.on('exit', done)
    })
    return { code, commands: (await readFile(log, 'utf8')).trim().split('\n') }
  }
  assert.deepEqual(await run('ok', 'Loaded image: transfer:1', 0), {
    code: 0,
    commands: ['docker load', 'docker tag transfer:1 runner:dev', 'docker image rm transfer:1'],
  })
  // The image store can report a failed unpack and still exit 0.
  const unpack = 'Error unpacking image: write /var/lib/docker: no space left on device'
  for (const [name, out, status] of [
    ['unpack', unpack, 0],
    ['failed', 'failed to load', 1],
  ]) {
    assert.deepEqual(
      await run(name, out, status),
      { code: 1, commands: ['docker load', 'docker image rm transfer:1'] },
      name,
    )
  }
})

test('a keeper from another checkout or for another image is reinstalled, closed, by the refresh', async (t) => {
  const fake = await prepared(t)
  fake.state.keeper = { ...fake.state.keeper, marker: 'f'.repeat(64) }
  assert.equal(await fake.refresh(), true)
  assert.deepEqual(fake.actions, ['turn-keeper.sh'])
  fake.actions.length = 0
  assert.equal(await fake.refresh(), false)
  assert.deepEqual(fake.actions, [])
})

test('a relay started after the first check stops the setup and the refresh before the VM changes', async (t) => {
  const { VmKeeperError } = require('../dev/vm-keeper.cjs')
  const checkRelays = () => {
    throw new VmKeeperError('vm_relays_running', 'bench-agent-test (pids 42)')
  }
  const fake = await prepared(t)
  fake.state.keeper = { ...fake.state.keeper, marker: 'f'.repeat(64) }
  await assert.rejects(fake.refresh({ checkRelays }), (error) => {
    assert.match(String(error.cause ?? error), /vm_relays_running/)
    return true
  })
  await assert.rejects(
    fake.setup({ checkRelays, plan: { keepRunning: true } }),
    /vm_relays_running/,
  )
  assert.deepEqual(fake.actions, [])
  assert.equal(fake.state.fences, 0)
})

test('a keeper that is installed but not answering is reinstalled by the refresh', async (t) => {
  const fake = await prepared(t)
  fake.state.keeper = { ...fake.state.keeper, ready: false }
  assert.equal(await fake.refresh(), true)
  assert.deepEqual(fake.actions, ['turn-keeper.sh'])
})

test('a failed keeper install fails the refresh by name before the image or services change', async (t) => {
  const fake = await prepared(t)
  fake.state.guestLabel = 'old'
  fake.state.fail.add('turn-keeper.sh')
  await assert.rejects(fake.refresh(), (error) => {
    assert.equal(failureLine(error), 'vm_setup_step_failed: turn keeper in bench-agent-test')
    return true
  })
  assert.deepEqual(fake.actions, ['turn-keeper.sh'])
})

test('a setup refused by the VM lock or a running relay runs nothing', async (t) => {
  const { VmKeeperError } = require('../dev/vm-keeper.cjs')
  const fake = await world(t)
  const refusal = new VmKeeperError('vm_relays_running', 'bench-agent-test (pids 42)')
  await assert.rejects(
    fake.setup({
      serialise: () => {
        throw refusal
      },
    }),
    refusal,
  )
  assert.deepEqual(fake.actions, [])
})

test('the managed launcher takes the VM before anything, and a failed reopen fails its startup', async () => {
  const { order, steps } = launcherSteps(async () => true)
  steps.openAdmission = async () => {
    order.push('open failed')
    throw new Error('vm_turn_keeper_open_failed')
  }
  const vm = await startManagedVm(LAUNCH_PLAN, { steps, onBoot: () => {} })
  await assert.rejects(vm.confirmed, { message: 'vm_turn_keeper_open_failed' })
  assert.deepEqual([order[0], order.at(-2), order.at(-1)], ['serialise', 'confirm', 'open failed'])

  const refused = launcherSteps(async () => true)
  refused.steps.serialise = () => {
    throw new Error('vm_refresh_lock_held')
  }
  await assert.rejects(startManagedVm(LAUNCH_PLAN, { steps: refused.steps, onBoot: () => {} }), {
    message: 'vm_refresh_lock_held',
  })
  assert.deepEqual(refused.order, [])
})

test('a no-refresh start claims the guest install lock before reusing the keeper', async (t) => {
  const fake = await prepared(t)
  const prior = fake.state.installClaim
  assert.equal(await fake.refresh(), false)
  assert.equal(fake.state.lockedProbe, true)
  assert.match(fake.state.installClaim, /^[a-f0-9-]{36}$/)
  assert.notEqual(fake.state.installClaim, prior)
})
