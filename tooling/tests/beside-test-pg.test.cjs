const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const test = require('node:test')

const {
  besideArguments,
  besideFiles,
  checkoutFiles,
  insideUrl,
} = require('../../intake-server/scripts/beside-test-pg.cjs')

const FILES = ['src/live/live.integration.test.ts', 'src/db/authority.integration.test.ts']

test('only integration files run beside the server', () => {
  assert.equal(besideFiles(FILES), true)
  for (const other of ['src/main.functional.test.ts', 'src/dev/stack.functional.serial.test.ts']) {
    assert.equal(besideFiles([FILES[0], other]), false)
  }
})

test('the container shares the test server network, and one checkout runs once at a time', () => {
  const args = besideArguments('/work/one', FILES, '24.1.0')
  const named = (option, from = args) => from[from.indexOf(option) + 1]

  assert.equal(named('--network'), 'container:bench-intake-test-pg')
  assert.ok(args.includes('node:24.1.0-bookworm-slim'))
  assert.deepEqual(args.slice(-2), FILES)
  // Its cleanup must not take a database of the host's for one left by a process that is gone.
  assert.ok(args.some((argument) => /^INTAKE_TEST_PROCESS_SPACE=b[0-9a-f]{12}$/.test(argument)))
  assert.equal(named('--name'), named('--name', besideArguments('/work/one', [], '24.1.0')))
  assert.notEqual(named('--name'), named('--name', besideArguments('/work/two', [], '24.1.0')))
})

test('the admin secret stays out of the arguments', () => {
  const args = besideArguments('/work/one', FILES, '24.1.0')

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
  mkdirSync(join(checkout, 'src'))
  for (const file of ['.gitignore', 'src/kept.ts', 'src/gone.ts']) {
    writeFileSync(join(checkout, file), file === '.gitignore' ? '.env\n' : 'x\n')
  }
  git('add', '.')
  unlinkSync(join(checkout, 'src/gone.ts'))
  writeFileSync(join(checkout, 'src/new file.ts'), 'x\n')
  writeFileSync(join(checkout, '.env'), 'SECRET=1\n')

  assert.deepEqual(checkoutFiles(checkout).split('\0').sort(), [
    '.gitignore',
    'src/kept.ts',
    'src/new file.ts',
  ])
})
