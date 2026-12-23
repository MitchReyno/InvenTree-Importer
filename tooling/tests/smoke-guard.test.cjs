const test = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { chmod, mkdir, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')

const SMOKE = resolve(__dirname, '../deployment/tests/dispatch/smoke.sh')

// Stands in for Lima: logs every call, and lists the VM's containers as `FAKE_CONTAINERS`.
const FAKE_LIMACTL = `#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_LOG"
case "$*" in
  *"docker image inspect"*) echo "$FAKE_TARGET" ;;
  *"tar xf -"*) cat >/dev/null ;;
  *"sudo sh -s -- /tmp/bench-pair-"*)
    # Run the real seed script under the scratch root, then stop before database setup.
    shift 8
    echo "relay tools: $INTAKE_VM_BUILTIN_TOOLS" >> "$FAKE_LOG"
    sh -s -- "$FAKE_PAIR" "$@" && echo seeded >> "$FAKE_LOG"
    exit 23 ;;
  *"docker ps -a --format {{.Names}}"*) printf '%b' "$FAKE_CONTAINERS" ;;
esac
exit 0
`

// Stands in for host Docker: logs every call and finds nothing.
const FAKE_DOCKER = `#!/bin/sh
printf 'docker %s\\n' "$*" >> "$FAKE_LOG"
[ "$1" != run ] || exit 1
exit 0
`

/** Runs smoke.sh against the fake VM, returning its exit code, error output and the call log. */
async function smoke(t, env) {
  const dir = await mkdtemp(join(tmpdir(), 'smoke-guard-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'limactl'), FAKE_LIMACTL)
  await writeFile(join(dir, 'docker'), FAKE_DOCKER)
  await chmod(join(dir, 'limactl'), 0o755)
  await chmod(join(dir, 'docker'), 0o755)
  // The fixture runs as guest root in smoke.sh. Keep ownership local here.
  await writeFile(join(dir, 'chown'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const log = join(dir, 'calls.log')
  await writeFile(log, '')
  const child = spawn('bash', [SMOKE, 'bench-test-vm', 'bench-intake-runner:test'], {
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, FAKE_LOG: log, TMPDIR: dir, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stderr = ''
  child.stderr.on('data', (bytes) => (stderr += bytes))
  child.stdout.resume()
  const [code] = await once(child, 'exit')
  return { code, stderr, calls: (await readFile(log, 'utf8')).split('\n').filter(Boolean) }
}

for (const lifecycle of ['', 'controlled']) {
  test(`a ${lifecycle || 'default'} run with status forwarding refuses a VM with other containers`, async (t) => {
    const run = await smoke(t, {
      INTAKE_TEST_VM_LIFECYCLE: lifecycle,
      INTAKE_VM_STATUS_FORWARDING: '1',
      FAKE_CONTAINERS: 'bench-claude-management\\nbench-claude-catalog\\nbench-tool-old\\n',
    })
    assert.equal(run.code, 2, run.stderr)
    assert.match(
      run.stderr,
      /bench-test-vm already runs other containers \(bench-claude-management bench-claude-catalog \); a run with status forwarding \(INTAKE_VM_STATUS_FORWARDING=1\) needs a dedicated VM/,
    )
    // Nothing reached the services: the inventory, then cleanup's own fixed calls only.
    assert.ok(
      !run.calls.some((call) => /docker exec|bench-claude-/.test(call)),
      run.calls.join('\n'),
    )
    assert.ok(!run.calls.some((call) => / mkdir -m 700 /.test(call)), 'no pairing was made')
    assert.doesNotMatch(run.stderr, /cleanup failed/)
  })
}

test('default smoke seeds only inert key versions, and gives both key relays tool workers', async (t) => {
  const { TurnKeeper } = await import('../deployment/keeper/keeper.mjs')
  const { versionPath } = await import('../deployment/keeper/container-specs.mjs')
  const keeper = new TurnKeeper({})
  const dir = await mkdtemp(join(tmpdir(), 'smoke-key-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const run = await smoke(t, { INTAKE_TEST_VM_LIFECYCLE: '', FAKE_PAIR: dir })
  assert.ok(run.calls.includes('seeded'), run.stderr)
  assert.ok(run.calls.includes('relay tools: 1'), run.calls.join('\n'))
  // Without the file, the keeper would start the worker under another sandbox and still pass.
  assert.ok(
    run.calls.some((call) => /install -m 0444 .*\/browser-seccomp\.json$/.test(call)),
    run.calls.join('\n'),
  )
  for (const route of ['claude-key', 'codex-key']) {
    const binding = keeper.resolveSelector({ route, selector: 'default', guest_dir: dir })
    assert.equal(binding.credential_missing, false)
    assert.equal(
      await readFile(join(versionPath(dir, route, binding.version_id), 'secret'), 'utf8'),
      'fixture-only',
    )
  }
})

test('the capacity and raw-output fixtures supply the keeper with inert defaults', async (t) => {
  const { TurnKeeper } = await import('../deployment/keeper/keeper.mjs')
  const { versionPath } = await import('../deployment/keeper/container-specs.mjs')
  const keeper = new TurnKeeper({})
  const root = await mkdtemp(join(tmpdir(), 'smoke-versions-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const mode of ['capacity', 'raw-output']) {
    const dir = join(root, mode)
    const resolveDefault = (route) =>
      keeper.resolveSelector({ route, selector: 'default', guest_dir: dir })
    assert.equal(resolveDefault('claude').credential_missing, true)
    const run = await smoke(t, {
      INTAKE_TEST_VM_LIFECYCLE: mode,
      FAKE_PAIR: dir,
      FAKE_TARGET: mode === 'capacity' ? 'controlled-lifecycle' : 'controlled-provider',
    })
    assert.ok(run.calls.includes('seeded'), run.stderr + run.calls.join('\n'))
    for (const route of mode === 'capacity' ? ['claude'] : ['claude', 'codex']) {
      const binding = resolveDefault(route)
      assert.equal(binding.credential_missing, false)
      const home = versionPath(dir, route, binding.version_id)
      const value = await readFile(join(home, route === 'claude' ? 'secret' : 'auth.json'), 'utf8')
      if (route === 'claude') assert.equal(value, 'sk-ant-oat01-smoke-sentinel-token')
      else assert.equal(JSON.parse(value).tokens.access_token, 'codex-account-canary-5f1e0c9b')
    }
  }
})

test('default smoke requires completed journals in each actual supervisor mount', async (t) => {
  const { toolTurn } = await import('../deployment/keeper/container-specs.mjs')
  const dir = await mkdtemp(join(tmpdir(), 'smoke-journals-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const script = await readFile(resolve(SMOKE, '../check-journals.sh'))
  const check = () => {
    const child = spawn('sh', ['-s', '--', dir], { stdio: ['pipe', 'ignore', 'ignore'] })
    child.stdin.end(script)
    return once(child, 'close').then(([code]) => code)
  }
  // guest-turn.ts names a journal by lineage, attempt and turn. journal.ts
  // writes the command digest followed by its terminal outcome.
  async function journal(route, turn, outcome) {
    const launch = toolTurn({
      route,
      guestDir: dir,
      turnDir: join(dir, 'turn'),
      runId: '1'.repeat(36),
      image: 'fixture',
      delivery: 'file',
    })
    const bind = launch.peer.args.find((arg) => arg.endsWith(':/home/node/sessions'))
    const root = bind.slice(0, -':/home/node/sessions'.length)
    const cwd = join(root, '1'.repeat(36))
    await mkdir(cwd, { recursive: true })
    const file = join(cwd, '2'.repeat(36) + '-' + turn)
    await writeFile(file, 'c'.repeat(64) + '\n' + outcome + '\n')
    return file
  }
  await journal('claude-key', 1, 'done')
  const codex = await journal('codex-key', 1, 'done')
  assert.equal(await check(), 0)
  await journal('codex-key', 1, 'agent_turn_failed')
  await writeFile(join(codex, '../printed'), 'done\n')
  assert.equal(await check(), 1)
  await journal('codex-key', 1, 'done')
  await journal('codex-key', 2, 'done')
  assert.equal(await check(), 1)
})
