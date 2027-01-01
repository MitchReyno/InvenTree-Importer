const test = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync, spawn } = require('node:child_process')
const { once } = require('node:events')
const { chmod, mkdir, mkdtemp, rm, symlink, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

const KEEPER = resolve(__dirname, '../dev/vm-keeper.cjs')
const {
  checkNoRelays,
  claimVmLock,
  hostRelays,
  keeperConfig,
  keeperProbe,
  parseKeeperProbe,
  readProcessEnvironment,
} = require(KEEPER)
const { launcherVmLock } = require('../dev/vm-setup.cjs')

test("relays are found by their VM argument, from any checkout, and other VMs' are not", () => {
  const ps = () => [
    { pid: 10, command: 'node /a/tooling/deployment/bridge/relay.mjs bench-agent-m1 14313 /g img' },
    { pid: 11, command: 'node relay.mjs bench-agent-m1 14313 /g img' },
    { pid: 12, command: 'node /b/relay.mjs bench-agent-m1-other 14313 /g img' },
    { pid: 13, command: 'vim relay.mjs.bak bench-agent-m1' },
    { pid: 14, command: 'node /a/tooling/dev.cjs' },
  ]
  assert.deepEqual(hostRelays('bench-agent-m1', { ps, environmentOf: () => '' }), [10, 11])
})

test('a relay in another Lima home is left out, and one whose home is unknown is kept', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'lima-homes-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const ours = join(root, 'ours')
  const other = join(root, 'their lima')
  await mkdir(join(ours, '.lima'), { recursive: true })
  await mkdir(join(other, '.lima'), { recursive: true })
  await mkdir(join(root, 'cut NAME=x'))
  await mkdir(join(root, 'cut'))
  await mkdir(join(root, 'cut '))
  await symlink(join(ours, '.lima'), join(root, 'link'))
  const relay = 'node /a/relay.mjs bench-agent 14313 /g img'
  const env = { LIMA_HOME: join(ours, '.lima') }
  const found = (environment, own = env) =>
    hostRelays('bench-agent', {
      env: own,
      ps: () => [{ pid: 10, command: relay }],
      environmentOf: () => environment && `${relay} ${environment}`,
    }).length === 1

  const same = {
    'the same LIMA_HOME': `PATH=/bin HOME=/nowhere LIMA_HOME=${ours}/.lima LANG=C`,
    'a symlink to it': `HOME=/nowhere LIMA_HOME=${root}/link`,
    'the default under HOME': `HOME=${ours} LANG=C`,
    'an empty LIMA_HOME': `HOME=${ours} LIMA_HOME= LANG=C`,
  }
  const unknown = {
    'no environment': '',
    'no home in it': 'PATH=/bin LANG=C',
    'a home that is gone': `HOME=${other} LIMA_HOME=${root}/gone`,
    'a relative home': `HOME=${other} LIMA_HOME=their`,
    'a home that reads as two': `HOME=${other} LIMA_HOME=${root}/cut NAME=x LANG=C`,
    'a home that may end in a space': `HOME=${other} LIMA_HOME=${root}/cut  LANG=C`,
    'two candidate values': `HOME=${other} NOTE=x LIMA_HOME=${other} LIMA_HOME=${ours}/.lima`,
  }
  const elsewhere = {
    'another LIMA_HOME, with a space': `HOME=${ours} LIMA_HOME=${other}/.lima LANG=C`,
    'the default under another HOME': `MY_LIMA_HOME=${ours}/.lima HOME=${other}`,
  }
  for (const [name, environment] of Object.entries({ ...same, ...unknown })) {
    assert.equal(found(environment), true, name)
  }
  for (const [name, environment] of Object.entries(elsewhere)) {
    assert.equal(found(environment), false, name)
  }
  // This setup's own home can't be read either, so nothing is ruled out.
  assert.equal(
    found(elsewhere['another LIMA_HOME, with a space'], { LIMA_HOME: join(root, 'no') }),
    true,
  )
})

test("a running process's Lima home is read from the process itself", async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'lima-homes-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  // It ends in a space, and is the last thing `ps` prints.
  const [ours, theirs] = [join(root, 'ours'), join(root, 'theirs ')]
  await mkdir(ours)
  await mkdir(theirs)
  await writeFile(join(root, 'relay.mjs'), "console.log('up'); setInterval(() => {}, 1000)")
  const child = spawn(process.execPath, [join(root, 'relay.mjs'), 'bench-agent-fake'], {
    stdio: ['ignore', 'pipe', 'ignore'],
    env: { HOME: root, LIMA_HOME: theirs },
  })
  t.after(() => child.kill('SIGKILL'))
  await once(child.stdout, 'data')
  // Only this child is listed; the machine's own processes are never searched.
  const ps = () => [{ pid: child.pid, command: 'node relay.mjs bench-agent-fake' }]
  assert.match(readProcessEnvironment(child.pid), / LIMA_HOME=/)
  assert.doesNotThrow(() => checkNoRelays('bench-agent-fake', { env: { LIMA_HOME: ours }, ps }))
  const refused = { code: 'vm_relays_running' }
  const check = () => checkNoRelays('bench-agent-fake', { env: { LIMA_HOME: theirs }, ps })
  assert.throws(check, refused)
  // With this directory too, which of the two the relay uses can't be told.
  await mkdir(theirs.trimEnd())
  assert.throws(check, refused)
})

async function limaHome(t) {
  const home = await mkdtemp(join(tmpdir(), 'lima-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  return { LIMA_HOME: home }
}

test('a VM lock refuses a second claim until released, and is separate per VM', async (t) => {
  const env = await limaHome(t)
  const release = await claimVmLock('bench-agent-a', { env })
  await assert.rejects(claimVmLock('bench-agent-a', { env }), { code: 'vm_refresh_lock_held' })
  ;(await claimVmLock('bench-agent-b', { env }))()
  release()
  await waitFor(async () => {
    try {
      ;(await claimVmLock('bench-agent-a', { env }))()
      return true
    } catch {
      return false
    }
  })
})

test('a launcher that starts its VM side again after a pause keeps the lock it has', async (t) => {
  const env = await limaHome(t)
  const claim = (plan, options) => claimVmLock(plan.name, options)
  let claims = 0
  const lockVm = launcherVmLock((plan, options) => {
    claims += 1
    return claim(plan, options)
  })
  await lockVm({ name: 'bench-agent-a' }, { env })
  await lockVm({ name: 'bench-agent-a' }, { env })
  assert.equal(claims, 1)
  await assert.rejects(claimVmLock('bench-agent-a', { env }), { code: 'vm_refresh_lock_held' })
  // The settings can name another VM by then.
  await lockVm({ name: 'bench-agent-b' }, { env })
  await assert.rejects(claimVmLock('bench-agent-b', { env }), { code: 'vm_refresh_lock_held' })
  // A refused claim is not remembered as held.
  const other = launcherVmLock(claim)
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await assert.rejects(other({ name: 'bench-agent-a' }, { env }), {
      code: 'vm_refresh_lock_held',
    })
  }
})

test('a VM lock is freed when its holder dies, however it dies', async (t) => {
  const env = await limaHome(t)
  const holder = spawn(
    process.execPath,
    [
      '-e',
      `require(${JSON.stringify(KEEPER)}).claimVmLock('bench-agent-a', { env: { LIMA_HOME: ${JSON.stringify(env.LIMA_HOME)} } }).then(() => { console.log('held'); setInterval(() => {}, 1000) })`,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'] },
  )
  t.after(() => holder.kill('SIGKILL'))
  await once(holder.stdout, 'data')
  await assert.rejects(claimVmLock('bench-agent-a', { env }), { code: 'vm_refresh_lock_held' })
  holder.kill('SIGKILL')
  await waitFor(async () => {
    try {
      ;(await claimVmLock('bench-agent-a', { env }))()
      return true
    } catch {
      return false
    }
  })
})

test('of many claims racing for a free VM lock, exactly one wins', async (t) => {
  const env = await limaHome(t)
  const outcomes = await Promise.allSettled(
    Array.from({ length: 8 }, () => claimVmLock('bench-agent-a', { env })),
  )
  const won = outcomes.filter((outcome) => outcome.status === 'fulfilled')
  assert.equal(won.length, 1)
  won[0].value()
})

async function waitFor(check, ms = 5000) {
  const deadline = Date.now() + ms
  while (!(await check())) {
    assert.ok(Date.now() < deadline, 'timed out')
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

test('the keeper probe reads the files exactly as the installer writes them', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'probe-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const marker = 'a'.repeat(64)
  const config = keeperConfig({ guestDir: '/guest', image: 'runner:test', digest: 'b'.repeat(64) })
  // install.sh ends each with a newline.
  await writeFile(join(dir, 'marker'), `${marker}\n`)
  await writeFile(join(dir, 'config.json'), `${config}\n`)
  await writeFile(join(dir, 'bench-turn'), '#!/bin/sh\nexit 0\n')
  await chmod(join(dir, 'bench-turn'), 0o755)
  // The guest's `timeout`; macOS has none.
  await writeFile(join(dir, 'timeout'), '#!/bin/sh\nshift\nexec "$@"\n')
  await chmod(join(dir, 'timeout'), 0o755)
  const run = (env) =>
    execFileSync('sh', ['-c', keeperProbe(join(dir, 'marker'), join(dir, 'config.json')), 'sh'], {
      encoding: 'utf8',
      env: { ...process.env, ...env },
    })
  assert.deepEqual(parseKeeperProbe(run({ PATH: `${dir}:${process.env.PATH}` })), {
    marker,
    config,
    ready: true,
  })
  // No keeper client on the path: installed, not ready.
  assert.equal(parseKeeperProbe(run({ PATH: '/usr/bin:/bin' })).ready, false)
})

test("a Ctrl-C the refresh survives doesn't free its VM lock", async (t) => {
  const env = await limaHome(t)
  // Like vm:setup, it lets an interrupted step finish rather than dying on the first Ctrl-C.
  const holder = spawn(
    process.execPath,
    [
      '-e',
      `process.on('SIGINT', () => console.log('interrupted')); require(${JSON.stringify(KEEPER)}).claimVmLock('bench-agent-a', { env: { LIMA_HOME: ${JSON.stringify(env.LIMA_HOME)} } }).then(() => { console.log('held'); setInterval(() => {}, 1000) })`,
    ],
    { stdio: ['ignore', 'pipe', 'inherit'], detached: true },
  )
  t.after(() => holder.kill('SIGKILL'))
  await once(holder.stdout, 'data')
  // The terminal sends Ctrl-C to the whole foreground process group.
  process.kill(-holder.pid, 'SIGINT')
  await once(holder.stdout, 'data')
  await delay(300)
  await assert.rejects(claimVmLock('bench-agent-a', { env }), { code: 'vm_refresh_lock_held' })
  holder.kill('SIGKILL')
  await waitFor(async () => {
    try {
      ;(await claimVmLock('bench-agent-a', { env }))()
      return true
    } catch {
      return false
    }
  })
})

test("a keeper that accepts the probe's call but never answers reads as not ready, at the probe's deadline", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'probe-hang-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const marker = 'a'.repeat(64)
  await writeFile(join(dir, 'marker'), `${marker}\n`)
  await writeFile(join(dir, 'config.json'), '{}\n')
  // A status call that never answers, and a `timeout` with the guest's meaning (macOS has none).
  await writeFile(join(dir, 'bench-turn'), '#!/bin/sh\nexec sleep 30\n')
  await writeFile(
    join(dir, 'timeout'),
    '#!/bin/sh\nshift\nexec perl -e \'alarm 1; exec @ARGV or die\' "$@"\n',
  )
  await chmod(join(dir, 'bench-turn'), 0o755)
  await chmod(join(dir, 'timeout'), 0o755)
  const began = Date.now()
  const output = execFileSync(
    'sh',
    ['-c', keeperProbe(join(dir, 'marker'), join(dir, 'config.json')), 'sh'],
    {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
      timeout: 20_000,
    },
  )
  assert.ok(Date.now() - began < 10_000, 'the probe answered at its deadline')
  assert.deepEqual(parseKeeperProbe(output), { marker, config: '{}', ready: false })
})

test(
  'a second checkout waits for the guest install after the first host is killed',
  { timeout: 15000 },
  async (t) => {
    const { claimInstall, fenceTurns, openTurns } = require(KEEPER)
    const home = await limaHome(t)
    const root = home.LIMA_HOME
    const env = {
      ...process.env,
      ...home,
      BENCH_TURN_KEEPER_ROOT: root,
      PATH: root + ':' + process.env.PATH,
    }
    // macOS has no flock command. Lock the same inherited file description as BusyBox flock 9.
    await writeFile(
      join(root, 'flock'),
      `#!/usr/bin/perl
use Fcntl qw(:flock);
open(my $lock, ">&=$ARGV[0]") or die $!;
flock($lock,LOCK_EX) or die $!;
`,
      { mode: 0o755 },
    )
    const host = spawn(
      process.execPath,
      [
        '-e',
        `require(${JSON.stringify(KEEPER)}).claimVmLock("bench-agent-a").then(()=>{console.log("held");setInterval(()=>{},1000)})`,
      ],
      { env },
    )
    t.after(() => host.kill('SIGKILL'))
    await once(host.stdout, 'data')
    // The old guest is already inside the install lock. Let it finish only after takeover.
    const installer = spawn(
      'sh',
      [
        '-c',
        claimInstall('echo paused; read reply; echo installed > "$state/marker"'),
        'sh',
        'first',
        'none',
      ],
      { env },
    )
    t.after(() => installer.kill('SIGKILL'))
    await once(installer.stdout, 'data')
    // The reuse path can also have sent a fence whose guest shell hasn't run yet.
    let delayedFence
    await fenceTurns({
      plan: { name: 'bench-agent-a' },
      installClaim: 'first',
      checkRelays: () => {},
      exec: async (_, args) => {
        delayedFence = args.slice(args.indexOf('sh') + 1)
      },
    })
    let delayedOpen
    await openTurns({
      plan: { name: 'bench-agent-a' },
      installClaim: 'first',
      digest: 'digest',
      exec: async (_, args) => {
        delayedOpen = args.slice(args.indexOf('sh') + 1)
      },
    })
    host.kill('SIGKILL')
    let release
    await waitFor(async () => {
      release = await claimVmLock('bench-agent-a', { env }).catch(() => undefined)
      return Boolean(release)
    })
    t.after(release)
    const successor = spawn(
      'sh',
      ['-c', claimInstall('cat "$state/marker"'), 'sh', 'second', 'first'],
      {
        env,
      },
    )
    t.after(() => successor.kill('SIGKILL'))
    const closed = once(successor, 'close')
    let observed = ''
    successor.stdout.on('data', (chunk) => {
      observed += chunk
    })
    await delay(100)
    assert.equal(successor.exitCode, null)
    installer.stdin.end('finish\n')
    assert.equal((await closed)[0], 0)
    assert.equal(observed.trim(), 'installed')
    // A previous host sent a claim against the first owner. Its shell reaches the
    // guest lock only now, after the successor's probe and before it opens admission.
    const delayedClaim = ['-c', claimInstall('echo superseded'), 'sh', 'late', 'first']
    assert.equal(execFileSync('sh', delayedClaim, { env, encoding: 'utf8' }).trim(), 'owner second')
    // Stand in for the guest's timeout command and record any late admission change.
    await writeFile(
      join(root, 'timeout'),
      '#!/bin/sh\ntest "$BENCH_TURN_INSTALL_CLAIM" = second || exit 1\necho "$*" >> "$BENCH_TURN_KEEPER_ROOT/actions"\n',
      { mode: 0o755 },
    )
    assert.throws(() => execFileSync('sh', delayedFence, { env }))
    assert.throws(() => execFileSync('sh', delayedOpen, { env }))
    assert.equal(require('node:fs').existsSync(join(root, 'actions')), false)
    execFileSync('sh', [...delayedFence.slice(0, -1), 'second'], { env })
    assert.match(
      require('node:fs').readFileSync(join(root, 'actions'), 'utf8'),
      /bench-turn close.*\n.*bench-turn drain/,
    )
  },
)
