const test = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { mkdtemp, readFile, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { delimiter, join, resolve } = require('node:path')

const repository = resolve(__dirname, '../..')
const STOPPED =
  'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?'
const DENIED =
  'permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock'
const SENTENCE = 'Docker is not running. Start Docker and try again.'

async function fakeDocker(stderr) {
  const directory = await mkdtemp(join(tmpdir(), 'dev-docker-'))
  const log = join(directory, 'args')
  const script = `#!/bin/sh
printf '%s\\n' "$*" >> ${JSON.stringify(log)}
echo ${JSON.stringify(stderr)} >&2
exit 1
`
  await writeFile(join(directory, 'docker'), script, { mode: 0o755 })
  return { directory, log }
}

function launch(args, bin, settings = {}) {
  const child = spawn(process.execPath, args, {
    cwd: repository,
    env: {
      ...settings,
      PATH: `${bin}${delimiter}${process.env.PATH}`,
      HOME: bin,
      USER: 'dev',
      LOGNAME: 'dev',
      TMPDIR: bin,
      LANG: 'C',
      INTAKE_ENV_FILE: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let stdout = ''
  let stderr = ''
  const timer = setTimeout(() => {
    child.kill('SIGKILL')
  }, 20000)
  child.stdout.on('data', (chunk) => {
    stdout += chunk
  })
  child.stderr.on('data', (chunk) => {
    stderr += chunk
  })
  return new Promise((done, reject) => {
    child.once('error', reject)
    child.once('close', (code, signal) => {
      clearTimeout(timer)
      if (signal === 'SIGKILL') {
        reject(new Error(`timed out\n${stdout}\n${stderr}`))
        return
      }
      done({ code, stdout, stderr })
    })
  })
}

test('pnpm dev says to start Docker and does not continue setup', async () => {
  const { directory, log } = await fakeDocker(STOPPED)
  const result = await launch(['tooling/dev.cjs'], directory)
  assert.equal(result.code, 1)
  assert.equal(result.stderr.trim(), SENTENCE)
  assert.doesNotMatch(result.stderr, /development_setup_failed|development_startup_failed/)
  assert.equal(await readFile(log, 'utf8'), 'info --format {{.ServerVersion}}\n')
})

test('db:intake says to start Docker instead of a generic service failure', async () => {
  const { directory, log } = await fakeDocker(STOPPED)
  const result = await launch(['intake-server/scripts/dev-services.cjs', 'start'], directory)
  assert.equal(result.code, 78)
  assert.equal(result.stderr.trim(), SENTENCE)
  assert.doesNotMatch(result.stderr, /owned_service_action_failed/)
  assert.equal(await readFile(log, 'utf8'), 'info --format {{.ServerVersion}}\n')
})

test('inventree:dev says to start Docker instead of a postgres failure', async () => {
  const { directory, log } = await fakeDocker(STOPPED)
  const result = await launch(['tooling/inventree-dev/cli.cjs', 'up'], directory)
  assert.equal(result.code, 78)
  assert.equal(result.stderr.trim(), SENTENCE)
  assert.doesNotMatch(result.stdout + result.stderr, /postgres_start_failed|inventree_dev_failed/)
  assert.equal(await readFile(log, 'utf8'), 'info --format {{.ServerVersion}}\n')
})

test('a docker failure during service start stays one sentence', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dev-docker-'))
  const log = join(directory, 'args')
  const script = `#!/bin/sh
printf '%s\\n' "$*" >> ${JSON.stringify(log)}
if [ "$1" = info ]; then
  exit 0
fi
echo ${JSON.stringify(STOPPED)} >&2
exit 1
`
  await writeFile(join(directory, 'docker'), script, { mode: 0o755 })
  const result = await launch(['tooling/dev.cjs'], directory)
  assert.equal(result.code, 1)
  assert.equal(result.stderr.trim(), SENTENCE)
  assert.doesNotMatch(result.stderr, /development_setup_failed|owned_service_action_failed/)
  const args = await readFile(log, 'utf8')
  assert.match(args, /info --format \{\{\.ServerVersion\}\}/)
  assert.match(args, /^ps -a --format json$/m)
  assert.doesNotMatch(args, /compose/)
})

test('pnpm dev and pnpm agents:reap refuse the retired drain setting before anything starts', async () => {
  for (const value of ['true', 'false']) {
    for (const args of [['tooling/dev.cjs'], ['tooling/dev.cjs', '--reap-agents']]) {
      const { directory, log } = await fakeDocker(STOPPED)
      const result = await launch(args, directory, {
        INTAKE_USE_MOCK_AI_AGENTS: 'false',
        INTAKE_RUN_AGENTS_IN_VM: 'true',
        INTAKE_VM_AGENT_DRAIN: value,
      })
      assert.equal(result.code, 1)
      assert.match(result.stderr, /retired_development_setting/)
      assert.match(result.stderr, /INTAKE_VM_AGENT_DRAIN: unused; remove it/)
      // Docker was never asked, so no service was started.
      await assert.rejects(readFile(log, 'utf8'), { code: 'ENOENT' })
    }
  }
  // Control: without the setting the launch goes on to ask Docker.
  const { directory, log } = await fakeDocker(STOPPED)
  const control = await launch(['tooling/dev.cjs'], directory)
  assert.equal(control.stderr.trim(), SENTENCE)
  assert.equal(await readFile(log, 'utf8'), 'info --format {{.ServerVersion}}\n')
})

test('a docker permission failure is not reported as a stopped engine', async () => {
  const { directory } = await fakeDocker(DENIED)
  const result = await launch(['tooling/dev.cjs'], directory)
  assert.equal(result.code, 1)
  assert.doesNotMatch(result.stderr, /Docker is not running/)
  assert.match(result.stderr, /owned_service_action_failed/)
  assert.match(result.stderr, /development_setup_failed/)
})
