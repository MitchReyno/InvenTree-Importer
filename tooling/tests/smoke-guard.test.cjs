const test = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { chmod, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')

const SMOKE = resolve(__dirname, '../deployment/tests/dispatch/smoke.sh')

// Stands in for Lima: logs every call, and lists the VM's containers as `FAKE_CONTAINERS`.
const FAKE_LIMACTL = `#!/bin/sh
printf '%s\\n' "$*" >> "$FAKE_LOG"
case "$*" in
  *"docker ps -a --format {{.Names}}"*) printf '%b' "$FAKE_CONTAINERS" ;;
esac
exit 0
`

// Stands in for host Docker: logs every call and finds nothing.
const FAKE_DOCKER = `#!/bin/sh
printf 'docker %s\\n' "$*" >> "$FAKE_LOG"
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
