const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const test = require('node:test')

const {
  besideArguments,
  besideFiles,
  checkoutFiles,
  insideUrl,
  requireLocalDocker,
  TEST_SETTING,
} = require('../../intake-server/scripts/beside-test-pg.cjs')

const FILES = ['src/live/live.integration.test.ts', 'src/db/authority.integration.test.ts']

test('only integration files run beside the server', () => {
  assert.equal(besideFiles(FILES), true)
  for (const other of ['src/main.functional.test.ts', 'src/dev/stack.functional.serial.test.ts']) {
    assert.equal(besideFiles([FILES[0], other]), false)
  }
})

test('the container shares the test server network, and only one run is on it at a time', () => {
  const args = besideArguments('/work/one', FILES, '24.1.0', {})
  const named = (option, from = args) => from[from.indexOf(option) + 1]

  assert.equal(named('--network'), 'container:bench-intake-test-pg')
  assert.ok(args.includes('node:24.1.0-bookworm-slim'))
  assert.deepEqual(args.slice(-2), FILES)
  // Its cleanup must not take a database of the host's for one left by a process that is gone.
  assert.ok(args.some((argument) => /^INTAKE_TEST_PROCESS_SPACE=b[0-9a-f]{12}$/.test(argument)))
  // Another checkout takes the same name, which Docker refuses while the first is running.
  const other = besideArguments('/work/two', [], '24.1.0', {})
  assert.equal(named('--name', other), named('--name'))
})

test('the admin secret stays out of the arguments', () => {
  const args = besideArguments('/work/one', FILES, '24.1.0', {})

  assert.ok(args.includes('INTAKE_TEST_ADMIN_URL'))
  assert.equal(
    args.some((argument) => argument.includes('postgresql://')),
    false,
  )
  assert.equal(
    insideUrl('postgresql://postgres:secret@127.0.0.1:55434/postgres'),
    'postgresql://postgres:secret@127.0.0.1:5432/postgres',
  )
})

test('the copy holds the working tree: new and changed files, not deleted or ignored ones', (t) => {
  const checkout = mkdtempSync(join(tmpdir(), 'beside-pg-'))
  t.after(() => rmSync(checkout, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['-C', checkout, ...args], { stdio: 'ignore' })
  git('init')
  mkdirSync(join(checkout, 'server/src'), { recursive: true })
  for (const file of ['.gitignore', 'server/src/kept.ts', 'server/src/gone.ts']) {
    writeFileSync(join(checkout, file), file === '.gitignore' ? '.env\n' : 'x\n')
  }
  git('add', '.')
  unlinkSync(join(checkout, 'server/src/gone.ts'))
  writeFileSync(join(checkout, 'server/src/new file.ts'), 'x\n')
  writeFileSync(join(checkout, '.env'), 'SECRET=1\n')
  // New files that may hold a credential, and no ignore rule names.
  for (const file of ['.npmrc', 'token.json', 'server/src/.npmrc', 'server/src/keys.json']) {
    writeFileSync(join(checkout, file), 'SECRET=1\n')
  }

  assert.deepEqual(checkoutFiles(checkout).split('\0').sort(), [
    '.gitignore',
    'server/src/kept.ts',
    'server/src/new file.ts',
  ])
})

test('a run gets the host settings that choose its cases, and nothing else of the host', () => {
  const env = { CI: '1', TEST_PROFILE: 'deep', SEQUENCE_REPLAY: '{}', STOCK_SEQUENCE_SEED: '4' }
  const secret = { ANTHROPIC_API_KEY: 'x', HOME: '/home/me' }
  const args = besideArguments('/work/one', FILES, '24.1.0', { ...env, ...secret })

  for (const name of Object.keys(env)) {
    assert.equal(args[args.indexOf(name) - 1], '--env', name)
  }
  for (const name of Object.keys(secret)) {
    assert.equal(args.includes(name), false, name)
  }
})

test('every setting an integration file reads is passed on, or is set for the container', () => {
  const root = join(__dirname, '../..')
  const files = execFileSync('git', ['-C', root, 'ls-files', 'intake-server/src'], {
    encoding: 'utf8',
  })
    .split('\n')
    .filter((file) => file.endsWith('.integration.test.ts'))
  const missed = files.flatMap((file) =>
    [...readFileSync(join(root, file), 'utf8').matchAll(/\bprocess\.env\.([A-Z]\w+)/g)]
      .map(([, name]) => name)
      .filter((name) => name !== 'INTAKE_TEST_ADMIN_URL' && !TEST_SETTING.test(name))
      .map((name) => `${file}: ${name}`),
  )

  assert.ok(files.length > 100)
  assert.deepEqual(missed, [])
})

test('a Docker that is not reached through a local socket is refused', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'beside-docker-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const docker = join(directory, 'docker')
  const answering = (script) => writeFileSync(docker, `#!/bin/sh\n${script}\n`, { mode: 0o700 })

  answering('echo unix:///var/run/docker.sock')
  assert.doesNotThrow(() => requireLocalDocker(docker, {}))
  for (const script of ['echo ssh://builder', 'echo tcp://10.0.0.2:2376', 'exit 1']) {
    answering(script)
    // The variable names a local one; Docker's own answer is what counts.
    const env = { DOCKER_HOST: 'unix:///var/run/docker.sock' }
    assert.throws(() => requireLocalDocker(docker, env), /beside_pg_needs_local_docker/)
  }
})
