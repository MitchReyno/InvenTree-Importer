import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { allowedCapabilities } from '../test-placement/guard.mjs'
import { frontendUnitTestFiles } from '../test-placement/eslint.mjs'

const require = createRequire(import.meta.url)
const {
  CI_TEST_SCRIPTS,
  INTAKE_CI_SCRIPTS,
  checkPackages,
  scriptRunnerArguments,
} = require('../test-placement/check.cjs')

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const intake = join(root, 'intake-server')
const intakeSource = (path) => JSON.stringify(join(intake, 'src', path))

function fixture(files) {
  const directory = mkdtempSync(join(tmpdir(), 'test-placement-'))
  for (const [path, source] of Object.entries(files)) {
    mkdirSync(dirname(join(directory, path)), { recursive: true })
    writeFileSync(join(directory, path), source)
  }
  return directory
}

// The guard controls, cut from the real seams the design names.
const GUARD_CONTROLS = {
  'tests/unit/local/blob-store.test.ts': `
import test from 'node:test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BlobStore } from ${intakeSource('media/blobs/blob-store.service.ts')}

test('opens a blob store', async () => {
  await BlobStore.initialize(join(tmpdir(), 'placement-blob-root'), 'store')
})
`,
  'tests/unit/local/probe-default-transport.test.ts': `
import test from 'node:test'
import { configureReadTarget } from ${intakeSource('inventory/read-target.ts')}

const config = {
  origin: 'http://127.0.0.1:45678',
  actorId: 'actor',
  targetId: 'target',
  targetContextId: 'context',
  credentialRef: 'ref',
  apiKey: 'key',
  targetKind: 'configured' as const,
}

test('probes a candidate token', async () => {
  const target = configureReadTarget(config, 'http://127.0.0.1:45678', null)
  await target?.probeWith('candidate')
})
`,
  'tests/unit/local/caught-probe.test.ts': `
import test from 'node:test'
import assert from 'node:assert/strict'
import { probeResult } from ${intakeSource('header/connection.ts')}

test('an unreachable server reads as unavailable', async () => {
  const result = await probeResult(() => fetch('http://127.0.0.1:45678/api/part/?limit=1'))
  assert.equal(result.state, 'unavailable')
})
`,
  'tests/unit/local/checkpoint-write.test.ts': `
import test from 'node:test'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('writes and rereads a checkpoint', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'synthetic-lead-'))
  await writeFile(join(cwd, 'checkpoint.json'), '{}')
})
`,
  'tests/unit/local/real-child.test.ts': `
import test from 'node:test'
import { spawn } from 'node:child_process'

test('releases a real child', async () => {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10)'])
  await new Promise((resolve) => child.once('exit', resolve))
})
`,
  'tests/unit/local/injected-transport.test.ts': `
import test from 'node:test'
import assert from 'node:assert/strict'
import { probeResult } from ${intakeSource('header/connection.ts')}
import { inventoryTransport } from ${intakeSource('inventory/transport.ts')}

const profile = {
  kind: 'protected-read-only' as const,
  origin: 'http://inventory.test',
  targetId: 'target',
  contextId: 'context',
  protectedOrigins: ['http://inventory.test'],
  credential: 'candidate',
}

test('a fake transport answers the probe', async () => {
  const send = async () =>
    new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })
  const transport = inventoryTransport(profile, send)
  const result = await probeResult(() =>
    transport.verifyCandidate({ targetId: 'target', contextId: 'context' }),
  )
  assert.equal(result.state, 'reachable')
})
`,
  'tests/unit/local/fake-pool.test.ts': `
import test from 'node:test'
import assert from 'node:assert/strict'
import type { Pool } from 'pg'

test('a fake pool stands in for PostgreSQL', async () => {
  const pool = { query: async () => ({ rows: [{ ok: true }] }) } as unknown as Pool
  const result = await pool.query('select true as ok')
  assert.equal(result.rows[0].ok, true)
})
`,
  'tests/policy/local/reads-source.test.ts': `
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('reads source as data', () => {
  assert.match(readFileSync(${intakeSource('header/connection.ts')}, 'utf8'), /probeResult/)
})
`,
  'tests/unit/local/allowed-write.test.ts': `// test-placement-allow: fs-write writes one scratch file to show the exception path
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('an allowed write runs', () => {
  rmSync(mkdtempSync(join(tmpdir(), 'allowed-')), { recursive: true })
})
`,
  'tests/integration/local/writes.test.ts': `
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

test('integration files keep their effects', () => {
  rmSync(mkdtempSync(join(tmpdir(), 'integration-')), { recursive: true })
  spawnSync(process.execPath, ['-e', ''])
})
`,
}

// Where the promisified-exec control's child would leave its mark if it ran.
const EXEC_MARKER = join(tmpdir(), `placement-exec-marker-${process.pid}`)
rmSync(EXEC_MARKER, { force: true })

Object.assign(GUARD_CONTROLS, {
  'tests/unit/local/promisified-exec.test.ts': `
import test from 'node:test'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

test('runs a child through the promisified form', async () => {
  const script = "require('node:fs').writeFileSync(" + ${JSON.stringify(JSON.stringify(EXEC_MARKER))} + ", 'x')"
  await promisify(execFile)(process.execPath, ['-e', script]).catch(() => undefined)
})
`,
  'tests/unit/local/disposable-temp.test.ts': `
import test from 'node:test'
import { mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('makes a disposable temporary directory', () => {
  try {
    mkdtempDisposableSync(join(tmpdir(), 'disposable-')).remove()
  } catch {
    // swallowed on purpose
  }
})
`,
  'tests/unit/local/quoted-allow.test.ts': `
import test from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const quoted = '// test-placement-allow: fs-write quoted in data, not a header'

test('a quoted directive grants nothing', () => {
  try {
    rmSync(mkdtempSync(join(tmpdir(), quoted.length > 0 ? 'quoted-' : 'x-')), { recursive: true })
  } catch {
    // swallowed on purpose
  }
})
`,
  'tests/unit/local/split-allow.test.ts': `// test-placement-allow: fs-write
// with its reason on the next line
import test from 'node:test'

test('never runs', () => {})
`,
})

// A file the write controls aim at; it must keep its content.
const WRITE_TARGET = join(tmpdir(), `placement-write-target-${process.pid}`)
writeFileSync(WRITE_TARGET, 'original')
const TARGET = JSON.stringify(WRITE_TARGET)

Object.assign(GUARD_CONTROLS, {
  'tests/unit/local/read-with-write-flag.test.ts': `
import test from 'node:test'
import { readFile } from 'node:fs'
import { readFile as readFilePromise } from 'node:fs/promises'

test('reads with a truncating flag', async () => {
  await readFilePromise(${TARGET}, { flag: 'w' }).catch(() => undefined)
  await new Promise((resolve) => {
    try {
      readFile(${TARGET}, { flag: 'w' }, () => resolve(undefined))
    } catch {
      resolve(undefined)
    }
  })
})
`,
  'tests/unit/local/descriptor-write.test.ts': `
import test from 'node:test'
import { ftruncateSync, writeSync } from 'node:fs'

test('writes and truncates through a descriptor', () => {
  for (const call of [() => writeSync(999, 'x'), () => ftruncateSync(999)]) {
    try {
      call()
    } catch {
      // swallowed on purpose
    }
  }
})
`,
  'tests/unit/local/write-stream-class.test.ts': `
import test from 'node:test'
import { WriteStream } from 'node:fs'

test('constructs a write stream directly', () => {
  try {
    new WriteStream(${TARGET}).end('changed')
  } catch {
    // swallowed on purpose
  }
})
`,
  'tests/unit/local/reads-and-logs.test.ts': `
import test from 'node:test'
import assert from 'node:assert/strict'
import { createReadStream, readFileSync, ReadStream, writeSync } from 'node:fs'

test('reads files and writes to standard output', async () => {
  writeSync(1, '')
  assert.equal(readFileSync(${TARGET}, 'utf8'), 'original')
  const stream = createReadStream(${TARGET})
  assert.ok(stream instanceof ReadStream)
  for await (const chunk of stream) {
    assert.equal(String(chunk), 'original')
  }
})
`,
})

Object.assign(GUARD_CONTROLS, {
  'tests/unit/local/handle-metadata.test.ts': `
import test from 'node:test'
import { open } from 'node:fs/promises'

test('changes metadata through a read-only handle', async () => {
  const handle = await open(${TARGET}, 'r')
  try {
    await handle.chmod(0o600).catch(() => undefined)
  } finally {
    await handle.close()
  }
})
`,
  'tests/unit/local/truncating-open.test.ts': `
import test from 'node:test'
import { constants, openSync } from 'node:fs'

test('opens read-only with truncation', () => {
  try {
    openSync(${TARGET}, constants.O_RDONLY | constants.O_TRUNC)
  } catch {
    // swallowed on purpose
  }
})
`,
})

const DATABASE_TARGET = join(tmpdir(), `placement-database-${process.pid}.sqlite`)
rmSync(DATABASE_TARGET, { force: true })

Object.assign(GUARD_CONTROLS, {
  'tests/unit/local/file-database.test.ts': `
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'

test('opens a database file and writes to it', () => {
  try {
    const database = new DatabaseSync(${JSON.stringify(DATABASE_TARGET)})
    database.exec('CREATE TABLE t (x)')
    database.close()
  } catch {
    // swallowed on purpose
  }
})
`,
  'tests/unit/local/deferred-database.test.ts': `
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'

test('opens a database file later', () => {
  try {
    const database = new DatabaseSync(${JSON.stringify(DATABASE_TARGET)}, { open: false })
    database.open()
    database.exec('CREATE TABLE t (x)')
    database.close()
  } catch {
    // swallowed on purpose
  }
})
`,
  'tests/unit/local/memory-database.test.ts': `
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'

test('uses an in-memory database', () => {
  const database = new DatabaseSync(':memory:')
  database.exec('CREATE TABLE t (x)')
  database.close()
})
`,
})

Object.assign(GUARD_CONTROLS, {
  'tests/unit/local/dns-query.test.ts': `
import test from 'node:test'
import { resolve4 } from 'node:dns/promises'
import dns from 'node:dns'

test('looks up a host name', async () => {
  await resolve4('example.invalid').catch(() => undefined)
  await new Promise((resolve) => {
    try {
      dns.lookup('example.invalid', () => resolve(undefined))
    } catch {
      resolve(undefined)
    }
  })
})
`,
})

Object.assign(GUARD_CONTROLS, {
  'tests/unit/local/exit-cleanup.test.ts': `
import test from 'node:test'
import { execFileSync } from 'node:child_process'

process.on('exit', () => {
  try {
    execFileSync('true')
  } catch {
    // swallowed on purpose
  }
})

test('passes, then cleans up at exit', () => {})
`,
})

Object.assign(GUARD_CONTROLS, {
  'tests/unit/local/callable-read-stream.test.ts': `
import test from 'node:test'
import fs from 'node:fs'

test('reads through the stream class called without new', async () => {
  const stream = (fs.ReadStream as unknown as (path: string) => fs.ReadStream)(${TARGET})
  for await (const chunk of stream) {
    void chunk
  }
})
`,
  'tests/unit/local/callable-write-stream.test.ts': `
import test from 'node:test'
import fs from 'node:fs'

test('writes through the stream class called without new', () => {
  try {
    ;(fs.WriteStream as unknown as (path: string) => fs.WriteStream)(${TARGET}).end('changed')
  } catch {
    // swallowed on purpose
  }
})
`,
})

Object.assign(GUARD_CONTROLS, {
  'tests/unit/local/sharp-to-file.test.ts': `
import test from 'node:test'
import sharp from 'sharp'

test('writes an image file', async () => {
  const image = sharp({ create: { width: 1, height: 1, channels: 3, background: '#000' } })
  await image.png().toFile(${JSON.stringify(join(tmpdir(), `placement-sharp-${process.pid}.png`))}).catch(() => undefined)
})
`,
  'tests/unit/local/sharp-to-buffer.test.ts': `
import test from 'node:test'
import sharp from 'sharp'

test('renders an image in memory', async () => {
  const image = sharp({ create: { width: 1, height: 1, channels: 3, background: '#000' } })
  await image.png().toBuffer()
})
`,
})

Object.assign(GUARD_CONTROLS, {
  // tsx loads this file through esbuild, which must still work; the test's own call must not.
  'tests/unit/local/esbuild-transform.test.ts': `
import test from 'node:test'
import { transform } from 'esbuild'

test('transforms a string with esbuild', async () => {
  await transform('const a: number = 1', { loader: 'ts' }).catch(() => undefined)
})
`,
})

Object.assign(GUARD_CONTROLS, {
  // Node reads \`flag\` for files and \`flags\` for streams; the other spelling is ignored.
  'tests/unit/local/ignored-flag-option.test.ts': `
import test from 'node:test'
import { createReadStream, openSync, readFileSync } from 'node:fs'

test('reads with an option Node ignores', async () => {
  readFileSync(${TARGET}, { flags: 'w' } as never)
  for await (const chunk of createReadStream(${TARGET}, { flag: 'w' } as never)) {
    void chunk
  }
  // A stream given a descriptor ignores its flags.
  const fd = openSync(${TARGET}, 'r')
  for await (const chunk of createReadStream('', { fd, flags: 'r+' })) {
    void chunk
  }
})
`,
  'tests/unit/local/structured-stack.test.ts': `
import test from 'node:test'
import { execFileSync } from 'node:child_process'

test('starts a process under a structured stack formatter', () => {
  const prepare = Error.prepareStackTrace
  Error.prepareStackTrace = (_error, frames) => frames
  try {
    execFileSync('true')
  } catch {
    // swallowed on purpose
  } finally {
    Error.prepareStackTrace = prepare
  }
})
`,
})

Object.assign(GUARD_CONTROLS, {
  // \`readFile\` with a path ignores \`fd\` and still truncates with \`flag: 'w'\`.
  'tests/unit/local/read-file-with-fd-option.test.ts': `
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'

test('reads a path with a write flag beside an fd option', async () => {
  await readFile(${TARGET}, { fd: 0, flag: 'w' } as never).catch(() => undefined)
  try {
    readFileSync(${TARGET}, { encoding: 'utf8', fd: 0, flag: 'w' } as never)
  } catch {
    // swallowed on purpose
  }
})
`,
})

const MUST_FAIL = {
  'tests/unit/local/read-file-with-fd-option.test.ts': 'fs-write',
  'tests/unit/local/structured-stack.test.ts': 'process',
  'tests/unit/local/esbuild-transform.test.ts': 'process',
  'tests/unit/local/sharp-to-file.test.ts': 'fs-write',
  'tests/unit/local/callable-write-stream.test.ts': 'fs-write',
  'tests/unit/local/exit-cleanup.test.ts': 'process',
  'tests/unit/local/dns-query.test.ts': 'network',
  'tests/unit/local/file-database.test.ts': 'fs-write',
  'tests/unit/local/deferred-database.test.ts': 'fs-write',
  'tests/unit/local/handle-metadata.test.ts': 'fs-write',
  'tests/unit/local/truncating-open.test.ts': 'fs-write',
  'tests/unit/local/read-with-write-flag.test.ts': 'fs-write',
  'tests/unit/local/descriptor-write.test.ts': 'fs-write',
  'tests/unit/local/write-stream-class.test.ts': 'fs-write',
  'tests/unit/local/promisified-exec.test.ts': 'process',
  'tests/unit/local/disposable-temp.test.ts': 'fs-write',
  'tests/unit/local/quoted-allow.test.ts': 'fs-write',
  'tests/unit/local/blob-store.test.ts': 'fs-write',
  'tests/unit/local/probe-default-transport.test.ts': 'network',
  'tests/unit/local/caught-probe.test.ts': 'network',
  'tests/unit/local/checkpoint-write.test.ts': 'fs-write',
  'tests/unit/local/real-child.test.ts': 'process',
}

Object.assign(GUARD_CONTROLS, {
  'tests/unit/local/open-to-read.test.ts': `
import test from 'node:test'
import { close, open } from 'node:fs'
import { promisify } from 'node:util'

test('opens a file to read with the callback overload', async () => {
  await new Promise((resolve, reject) => {
    open(${TARGET}, (error, descriptor) => (error ? reject(error) : close(descriptor, resolve)))
  })
  const descriptor = await promisify(open)(${TARGET})
  await promisify(close)(descriptor)
})
`,
})

const MUST_PASS = [
  'tests/unit/local/ignored-flag-option.test.ts',
  'tests/unit/local/sharp-to-buffer.test.ts',
  'tests/unit/local/callable-read-stream.test.ts',
  'tests/unit/local/memory-database.test.ts',
  'tests/unit/local/open-to-read.test.ts',
  'tests/unit/local/reads-and-logs.test.ts',
  'tests/unit/local/injected-transport.test.ts',
  'tests/unit/local/fake-pool.test.ts',
  'tests/policy/local/reads-source.test.ts',
  'tests/unit/local/allowed-write.test.ts',
  'tests/integration/local/writes.test.ts',
]

const guardRuns = new Map()

/** Runs one control alone, collected by the intake fast-tier script's own arguments and glob. */
function runControl(file) {
  if (guardRuns.has(file)) {
    return guardRuns.get(file)
  }
  const directive = /(?:allowed-write|split-allow|quoted-allow)\.test/.test(file)
  // Intake refuses allowances, so a directive runs as the test kit's built-in-runner file does.
  const pkg = directive ? join(root, 'test-kit') : intake
  const directory = fixture({ [file]: GUARD_CONTROLS[file] })
  // The package's dependencies, such as Sharp, resolve from the fixture as from the package.
  symlinkSync(join(intake, 'node_modules'), join(directory, 'node_modules'), 'dir')
  const script = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'))
    .scripts.test.split(' && ')
    .find((command) => command.includes(' --test '))
  const args = scriptRunnerArguments(script, pkg, ['--test-reporter=tap', 'tests/**/*.test.ts'])
  const env = { ...process.env }
  // A nested node:test run skips its files while it sees the parent's context.
  delete env.NODE_TEST_CONTEXT
  const run = spawnSync(join(intake, 'node_modules/.bin/tsx'), args, {
    cwd: directory,
    env,
    encoding: 'utf8',
    timeout: 120_000,
  })
  rmSync(directory, { recursive: true, force: true })
  const output = `${run.stdout}\n${run.stderr}`
  const count = (label) => Number(output.match(new RegExp(`^# ${label} (\\d+)$`, 'm'))?.[1] ?? 0)
  const result = { output, status: run.status, tests: count('tests'), passed: count('pass') }
  guardRuns.set(file, result)
  return result
}

test('the intake fast-tier script loads the guard', () => {
  const script = JSON.parse(readFileSync(join(intake, 'package.json'), 'utf8')).scripts.test
  assert.match(script, /--import[= ]\S*tooling\/test-placement\/guard\.mjs/)
})

for (const [file, capability] of Object.entries(MUST_FAIL)) {
  test(`the guard fails ${file} for ${capability}`, () => {
    const { output, status, tests } = runControl(file)
    assert.ok(tests > 0, `${file} was not collected:\n${output}`)
    assert.match(output, new RegExp(`test_placement_guard: ${capability} in ${file}`))
    assert.notEqual(status, 0, `${file} was not failed by the runner:\n${output}`)
  })
}

for (const file of MUST_PASS) {
  test(`the guard lets ${file} pass`, () => {
    const { output, status, tests, passed } = runControl(file)
    assert.doesNotMatch(output, /test_placement_guard/)
    assert.equal(status, 0, `${file} failed:\n${output}`)
    assert.ok(tests > 0 && passed === tests, `${file} did not run and pass:\n${output}`)
  })
}

test('a refused Sharp write created no file', () => {
  runControl('tests/unit/local/sharp-to-file.test.ts')
  assert.equal(existsSync(join(tmpdir(), `placement-sharp-${process.pid}.png`)), false)
})

test('a refused database open created no file', () => {
  for (const file of [
    'tests/unit/local/file-database.test.ts',
    'tests/unit/local/deferred-database.test.ts',
  ]) {
    runControl(file)
    assert.equal(existsSync(DATABASE_TARGET), false, file)
  }
})

test('blocked writes left their target unchanged', () => {
  const mode = statSync(WRITE_TARGET).mode
  for (const file of [
    'tests/unit/local/read-with-write-flag.test.ts',
    'tests/unit/local/write-stream-class.test.ts',
    'tests/unit/local/handle-metadata.test.ts',
    'tests/unit/local/truncating-open.test.ts',
    'tests/unit/local/callable-write-stream.test.ts',
    'tests/unit/local/read-file-with-fd-option.test.ts',
  ]) {
    runControl(file)
    assert.equal(readFileSync(WRITE_TARGET, 'utf8'), 'original', file)
    assert.equal(statSync(WRITE_TARGET).mode, mode, file)
  }
})

test('the promisified child never ran', () => {
  runControl('tests/unit/local/promisified-exec.test.ts')
  assert.equal(existsSync(EXEC_MARKER), false)
})

test('a directive with its reason on the next line fails the file', () => {
  const { output, status } = runControl('tests/unit/local/split-allow.test.ts')
  assert.notEqual(status, 0, output)
  assert.match(output, /needs a capability and a reason on the same line/)
})

test('only leading comment lines grant an exception', () => {
  const { headerAllowances } = require('../test-placement/allow.cjs')
  const header = (source) => headerAllowances(source).allowances.map((entry) => entry.capability)
  assert.deepEqual(header('#!/usr/bin/env node\n// test-placement-allow: network one port\n'), [
    'network',
  ])
  assert.deepEqual(header('/* licence\n */\n// test-placement-allow: process one child\n'), [
    'process',
  ])
  assert.deepEqual(header("const s = '// test-placement-allow: network quoted'\n"), [])
  assert.deepEqual(header('import x from "y"\n// test-placement-allow: network too late\n'), [])
  assert.deepEqual(header('/* a */ import x from "y"\n// test-placement-allow: network late\n'), [])
  assert.deepEqual(
    header('/* a\n b */ import x from "y"\n// test-placement-allow: network late\n'),
    [],
  )
  assert.deepEqual(header('/* a */ // test-placement-allow: network one port\n'), ['network'])
  assert.deepEqual(headerAllowances('// test-placement-allow: network\n').problems, [
    'line 1: test-placement-allow needs a capability and a reason on the same line',
  ])
})

test('allow comments name only guard capabilities', () => {
  assert.deepEqual(
    [...allowedCapabilities('// test-placement-allow: network binds a loopback port\n').entries()],
    [['network', 'binds a loopback port']],
  )
  assert.throws(
    () => allowedCapabilities('// test-placement-allow: db because\n'),
    /unknown capability "db"/,
  )
})

// The static check: tiers, names and support capabilities.

const DATABASE_SUPPORT = {
  'pkg/tests/support/database.ts': `import { Pool } from 'pg'\nexport function isolatedDatabase() { return new Pool() }\n`,
  'pkg/tests/support/lot-pipeline.ts': `import { isolatedDatabase } from './database.ts'\nexport function formedBatch() { return isolatedDatabase() }\n`,
  'pkg/tests/support/capture-process.ts': `import { spawn } from 'node:child_process'\nimport { isolatedDatabase } from './database.ts'\nexport function start() { isolatedDatabase(); return spawn('node') }\n`,
  'pkg/tests/support/pure.ts': `import type { Pool } from 'pg'\nexport function rows(pool: Pool) { return pool }\n`,
}

function checkFixture(files, options = {}) {
  const directory = fixture({ ...DATABASE_SUPPORT, ...files })
  const packages = [
    {
      name: 'pkg',
      directory: join(directory, 'pkg'),
      kinds: ['unit', 'integration', 'functional', 'system', 'policy'],
      tiers: ['local', 'pg', 'process', 'serial'],
      legacyLayout: options.legacyLayout ?? false,
    },
  ]
  const result = checkPackages(packages)
  rmSync(directory, { recursive: true, force: true })
  return result
}

function rules(result) {
  return result.findings.map((finding) => `${finding.rule} ${finding.file}`)
}

const DEEP_FILES = {
  'pkg/tests/unit/local/quick.test.ts': 'export {}\n',
  'pkg/tests/unit/local/area/slow.deep.test.ts': 'export {}\n',
}
const LOCAL_WITHOUT_DEEP = "tsx --test 'tests/*/local/**/!(*.deep).test.ts'"
const DEEP_ONLY = "tsx --test 'tests/*/local/**/*.deep.test.ts'"

test('a deep test collected only by the deep command passes, and test leaves it out', () => {
  const result = checkFixture({
    ...DEEP_FILES,
    'pkg/package.json': JSON.stringify({
      scripts: { test: LOCAL_WITHOUT_DEEP, 'test:deep': DEEP_ONLY },
    }),
  })
  assert.deepEqual(rules(result), [])
})

test('a deep test that test also collects is reported', () => {
  const result = checkFixture({
    ...DEEP_FILES,
    'pkg/package.json': JSON.stringify({
      scripts: { test: "tsx --test 'tests/*/local/**/*.test.ts'", 'test:deep': DEEP_ONLY },
    }),
  })
  assert.deepEqual(rules(result), ['wrong-tier-script tests/unit/local/area/slow.deep.test.ts'])
})

test('a deep test no CI command collects is reported', () => {
  const result = checkFixture({
    ...DEEP_FILES,
    'pkg/package.json': JSON.stringify({ scripts: { test: LOCAL_WITHOUT_DEEP } }),
  })
  assert.deepEqual(rules(result), ['uncollected-test tests/unit/local/area/slow.deep.test.ts'])
})

test('a local file reaching database support fails', () => {
  const result = checkFixture({
    'pkg/tests/integration/local/capture/lots.test.ts': `import { formedBatch } from '../../../support/lot-pipeline.ts'\nformedBatch()\n`,
  })
  assert.deepEqual(rules(result), ['local-reaches-db tests/integration/local/capture/lots.test.ts'])
})

test('a local file may import the driver itself to stub it; reaching database support fails', () => {
  const result = checkFixture({
    'pkg/tests/integration/local/db/stub.test.ts': `import pg from 'pg'\npg.Client.prototype.connect = () => {}\n`,
    'pkg/tests/integration/local/db/reach.test.ts': `import { formedBatch } from '../../../support/lot-pipeline.ts'\nimport pg from 'pg'\nformedBatch(pg)\n`,
  })
  assert.deepEqual(rules(result), ['local-reaches-db tests/integration/local/db/reach.test.ts'])
})

test('a pg file without database support fails', () => {
  const result = checkFixture({
    'pkg/tests/functional/pg/capture/routes.test.ts': `import { rows } from '../../../support/pure.ts'\nrows\n`,
  })
  assert.deepEqual(rules(result), ['pg-without-db tests/functional/pg/capture/routes.test.ts'])
})

test('a unit file importing process support fails before it runs', () => {
  const result = checkFixture({
    'pkg/tests/unit/local/capture/start.test.ts': `import { start } from '../../../support/capture-process.ts'\nstart\n`,
  })
  assert.deepEqual(rules(result).sort(), [
    'local-reaches-db tests/unit/local/capture/start.test.ts',
    'unit-imports-effectful-support tests/unit/local/capture/start.test.ts',
  ])
})

test('a unit file may import the test kit and its fake pool, but not its I/O export', () => {
  const result = checkFixture({
    'pkg/tests/unit/local/pure.test.ts': `import { sha256Hex, runs } from '@invimport/test-kit'\nimport { fakePool } from '@invimport/test-kit/fake-pool'\nimport { ownedResources } from '@invimport/test-kit/owned'\nsha256Hex; runs; fakePool; ownedResources\n`,
    'pkg/tests/unit/local/io.test.ts': `import { freePort } from '@invimport/test-kit/io'\nfreePort\n`,
  })
  assert.deepEqual(rules(result), ['unit-imports-effectful-support tests/unit/local/io.test.ts'])
})

test('a type-only re-export carries no capability; a value re-export does', () => {
  const result = checkFixture({
    'pkg/tests/support/fake-pool.ts': `export { type Pool } from 'pg'\nexport function fakePool() { return {} }\n`,
    'pkg/tests/support/real-pool.ts': `export { type Pool, Client } from 'pg'\n`,
    'pkg/tests/unit/local/fake.test.ts': `import { fakePool } from '../../support/fake-pool.ts'\nfakePool\n`,
    'pkg/tests/unit/local/real.test.ts': `import { Client } from '../../support/real-pool.ts'\nClient\n`,
  })
  assert.deepEqual(rules(result), [
    'local-reaches-db tests/unit/local/real.test.ts',
    'unit-imports-effectful-support tests/unit/local/real.test.ts',
  ])
})

test('a support module that re-exports a file write passes it on', () => {
  const result = checkFixture({
    'pkg/tests/support/save.ts': "export { writeFile as save } from 'node:fs/promises'\n",
    'pkg/tests/support/all-fs.ts': "export * from 'node:fs/promises'\n",
    'pkg/tests/support/read.ts': "export { readFile as load } from 'node:fs/promises'\n",
    'pkg/tests/support/mode.ts': "export { chmod as setMode } from 'node:fs/promises'\n",
    'pkg/tests/support/promises.ts': "export { promises as io } from 'node:fs'\n",
    'pkg/tests/support/default.ts': "export { default as io } from 'node:fs/promises'\n",
    'pkg/tests/support/chain.ts':
      "import fs from 'node:fs'\nexport const save = (path: string) => fs.promises.writeFile(path, '')\n",
    'pkg/tests/support/binding.ts':
      "import { promises as files } from 'node:fs'\nexport const save = (path: string) => files.writeFile(path, '')\n",
    'pkg/tests/unit/local/mode.test.ts':
      "import { setMode } from '../../support/mode.ts'\nsetMode\n",
    'pkg/tests/unit/local/chain.test.ts': "import { save } from '../../support/chain.ts'\nsave\n",
    'pkg/tests/unit/local/binding.test.ts':
      "import { save } from '../../support/binding.ts'\nsave\n",
    'pkg/tests/unit/local/save.test.ts': "import { save } from '../../support/save.ts'\nsave\n",
    'pkg/tests/unit/local/all.test.ts':
      "import { writeFile } from '../../support/all-fs.ts'\nwriteFile\n",
    'pkg/tests/unit/local/load.test.ts': "import { load } from '../../support/read.ts'\nload\n",
    'pkg/tests/unit/local/promises.test.ts': "import { io } from '../../support/promises.ts'\nio\n",
    'pkg/tests/unit/local/default.test.ts': "import { io } from '../../support/default.ts'\nio\n",
  })
  assert.deepEqual(rules(result).sort(), [
    'unit-imports-effectful-support tests/unit/local/all.test.ts',
    'unit-imports-effectful-support tests/unit/local/binding.test.ts',
    'unit-imports-effectful-support tests/unit/local/chain.test.ts',
    'unit-imports-effectful-support tests/unit/local/default.test.ts',
    'unit-imports-effectful-support tests/unit/local/mode.test.ts',
    'unit-imports-effectful-support tests/unit/local/promises.test.ts',
    'unit-imports-effectful-support tests/unit/local/save.test.ts',
  ])
})

test('destructured file writes and CommonJS requires carry their capabilities', () => {
  const result = checkFixture({
    'pkg/tests/support/destructured.ts':
      "import fs from 'node:fs'\nconst { writeFile } = fs.promises\nexport const save = writeFile\n",
    'pkg/tests/support/destructured-late.ts':
      "const { writeFile } = fs.promises\nexport const save = writeFile\nimport fs from 'node:fs'\n",
    'pkg/tests/unit/local/destructured-late.test.ts':
      "import { save } from '../../support/destructured-late.ts'\nsave\n",
    'pkg/tests/support/named-late.ts':
      "const { writeFile } = io\nexport const save = writeFile\nimport { promises as io } from 'node:fs'\n",
    'pkg/tests/unit/local/named-late.test.ts':
      "import { save } from '../../support/named-late.ts'\nsave\n",
    'pkg/tests/support/destructured-read.ts':
      "import fs from 'node:fs'\nconst { readFile } = fs.promises\nexport const load = readFile\n",
    'pkg/tests/support/database.cjs': "const pg = require('pg')\nmodule.exports = { pg }\n",
    'pkg/tests/support/remove.cjs': "const { rm } = require('node:fs')\nmodule.exports = { rm }\n",
    'pkg/tests/support/paths.cjs': "const path = require('node:path')\nmodule.exports = { path }\n",
    'pkg/tests/unit/local/destructured.test.ts':
      "import { save } from '../../support/destructured.ts'\nsave\n",
    'pkg/tests/support/required-promises.cjs':
      "const { promises } = require('node:fs')\nconst { writeFile } = promises\nmodule.exports = { writeFile }\n",
    'pkg/tests/support/quoted-promises.cjs':
      "const { 'promises': io } = require('node:fs')\nconst { writeFile } = io\nmodule.exports = { writeFile }\n",
    'pkg/tests/support/quoted-promises-read.cjs':
      "const { 'promises': io } = require('node:fs')\nconst { readFile } = io\nmodule.exports = { readFile }\n",
    'pkg/tests/unit/local/quoted-promises.test.ts':
      "import support from '../../support/quoted-promises.cjs'\nsupport\n",
    'pkg/tests/unit/local/quoted-promises-read.test.ts':
      "import support from '../../support/quoted-promises-read.cjs'\nsupport\n",
    'pkg/tests/support/both-bindings.ts':
      "import fs, * as files from 'node:fs'\nvoid fs\nexport const save = (path: string) => files.writeFileSync(path, '')\n",
    'pkg/tests/unit/local/required-promises.test.ts':
      "import support from '../../support/required-promises.cjs'\nsupport\n",
    'pkg/tests/unit/local/both-bindings.test.ts':
      "import { save } from '../../support/both-bindings.ts'\nsave\n",
    'pkg/tests/unit/local/destructured-read.test.ts':
      "import { load } from '../../support/destructured-read.ts'\nload\n",
    'pkg/tests/unit/local/database.test.ts':
      "import support from '../../support/database.cjs'\nsupport\n",
    'pkg/tests/unit/local/remove.test.ts':
      "import support from '../../support/remove.cjs'\nsupport\n",
    'pkg/tests/unit/local/paths.test.ts':
      "import support from '../../support/paths.cjs'\nsupport\n",
  })
  assert.deepEqual(rules(result).sort(), [
    'local-reaches-db tests/unit/local/database.test.ts',
    'unit-imports-effectful-support tests/unit/local/both-bindings.test.ts',
    'unit-imports-effectful-support tests/unit/local/database.test.ts',
    'unit-imports-effectful-support tests/unit/local/destructured-late.test.ts',
    'unit-imports-effectful-support tests/unit/local/destructured.test.ts',
    'unit-imports-effectful-support tests/unit/local/named-late.test.ts',
    'unit-imports-effectful-support tests/unit/local/quoted-promises.test.ts',
    'unit-imports-effectful-support tests/unit/local/remove.test.ts',
    'unit-imports-effectful-support tests/unit/local/required-promises.test.ts',
  ])
})

test('a .js specifier reaches the TypeScript support module it names', () => {
  const result = checkFixture({
    'pkg/tests/support/database.ts': "import pg from 'pg'\nexport const database = pg\n",
    'pkg/tests/integration/local/compiled.test.ts':
      "import { database } from '../../support/database.js'\nexport default database\n",
  })
  assert.deepEqual(rules(result), ['local-reaches-db tests/integration/local/compiled.test.ts'])
})

test('a support import cycle cannot hide database support, in either scan order', () => {
  const support = {
    'pkg/tests/support/barrel.ts':
      "import { helper } from './helper.ts'\nimport pg from 'pg'\nexport { helper, pg }\n",
    'pkg/tests/support/helper.ts':
      "import { pg } from './barrel.ts'\nexport const helper = () => pg\n",
  }
  // Files are checked in path order, and `functional` sorts before `integration`.
  for (const [first, second] of [
    ['pkg/tests/functional/pg/a.test.ts', 'pkg/tests/integration/local/b.test.ts'],
    ['pkg/tests/functional/local/a.test.ts', 'pkg/tests/integration/pg/b.test.ts'],
  ]) {
    const result = checkFixture({
      ...support,
      [first]: first.includes('/pg/')
        ? "import { pg } from '../../support/barrel.ts'\nexport default pg\n"
        : "import { helper } from '../../support/helper.ts'\nexport default helper\n",
      [second]: second.includes('/pg/')
        ? "import { pg } from '../../support/barrel.ts'\nexport default pg\n"
        : "import { helper } from '../../support/helper.ts'\nexport default helper\n",
    })
    const local = [first, second].find((file) => file.includes('/local/')).replace('pkg/', '')
    assert.deepEqual(rules(result), [`local-reaches-db ${local}`], first)
  }
})

test('a type-only pg import keeps a unit file clean', () => {
  const result = checkFixture({
    'pkg/tests/unit/local/db/projection-gate.test.ts': `import type { Pool } from 'pg'\nimport { rows } from '../../../support/pure.ts'\nexport type P = Pool\nrows\n`,
  })
  assert.deepEqual(rules(result), [])
})

test('valid controls pass for each location', () => {
  const result = checkFixture({
    'pkg/tests/unit/local/agents/session/continuation.test.ts': `export {}\n`,
    'pkg/tests/policy/local/event-kinds.test.ts': `export {}\n`,
    'pkg/tests/integration/local/agents/child.test.ts': `import { spawn } from 'node:child_process'\nspawn\n`,
    'pkg/tests/functional/pg/capture/routes.test.ts': `import { formedBatch } from '../../../support/lot-pipeline.ts'\nformedBatch\n`,
    'pkg/tests/system/process/workers/recovery.test.ts': `import { start } from '../../../support/capture-process.ts'\nstart\n`,
    'pkg/tests/system/serial/vm/smoke.test.ts': `export {}\n`,
  })
  assert.deepEqual(rules(result), [])
})

test('unknown kinds and tiers, and unit files outside local, fail', () => {
  const result = checkFixture({
    'pkg/tests/acceptance/local/a.test.ts': `export {}\n`,
    'pkg/tests/integration/remote/b.test.ts': `export {}\n`,
    'pkg/tests/unit/pg/c.test.ts': `export {}\n`,
  })
  assert.deepEqual(rules(result).sort(), [
    'unit-outside-local tests/unit/pg/c.test.ts',
    'unknown-kind tests/acceptance/local/a.test.ts',
    'unknown-tier tests/integration/remote/b.test.ts',
  ])
})

test('the legacy layout passes only while the package allows it', () => {
  const files = { 'pkg/tests/pg/capture-process.test.ts': `export {}\n` }
  assert.deepEqual(rules(checkFixture(files, { legacyLayout: true })), [])
  assert.deepEqual(rules(checkFixture(files)), ['legacy-location tests/pg/capture-process.test.ts'])
})

test('allow comments are listed for review', () => {
  const result = checkFixture({
    'pkg/tests/unit/local/http/port.test.ts': `// test-placement-allow: network binds one loopback port\nexport {}\n`,
  })
  assert.deepEqual(result.allowances, [
    {
      file: 'tests/unit/local/http/port.test.ts',
      capability: 'network',
      reason: 'binds one loopback port',
    },
  ])
})

test('frontend unit files: aliased support and JSX are checked', () => {
  const directory = fixture({
    'frontend/package.json': '{}',
    'frontend/src/test/effectful.ts':
      "import { spawn } from 'node:child_process'\nexport const run = spawn\n",
    'frontend/src/test/pure.ts': 'export const answer = 42\n',
    'frontend/src/aliased-effect.test.ts':
      "import { run } from '#/test/effectful.ts'\nexport default run\n",
    'frontend/src/aliased-pure.test.ts':
      "import { answer } from '#/test/pure.ts'\nexport default answer\n",
    'frontend/src/markup.test.ts': 'export const view = <div />\n',
    'frontend/src/assertion.test.ts': 'export const value = <number>(1 as unknown)\n',
    'frontend/src/renamed.spec.ts': 'export {}\n',
  })
  try {
    const result = checkPackages([], { frontend: join(directory, 'frontend') })
    assert.deepEqual(result.findings.map((finding) => `${finding.rule} ${finding.file}`).sort(), [
      'jsx-in-unit-file src/markup.test.ts',
      'unit-imports-effectful-support src/aliased-effect.test.ts',
      'unknown-test-name src/renamed.spec.ts',
    ])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('a package test file no test script collects is reported', () => {
  const result = checkFixture({
    'pkg/package.json': JSON.stringify({
      scripts: {
        test: 'tsx --test tests/unit/local/*.test.ts',
        'test:pg': "tsx --test 'tests/integration/pg/**/*.test.ts'",
        'test:policy': "tsx --test 'tests/policy/**/*.test.ts'",
      },
    }),
    'pkg/tests/policy/local/only-local.test.ts': 'export {}\n',
    'pkg/src/colocated.test.ts': 'export {}\n',
    'pkg/tests/support/database.test.ts': 'export {}\n',
    'pkg/dist/built.test.js': 'export {}\n',
    'pkg/.tests/moved.test.ts': 'export {}\n',
    'pkg/tests/unit/local/coverage/moved.test.ts': 'export {}\n',
    'pkg/tests/integration/pg/.draft/hidden.test.ts':
      "import { isolatedDatabase } from '../../../support/database.ts'\nexport default isolatedDatabase\n",
    'pkg/tests/unit/local/kept.test.ts': 'export {}\n',
    'pkg/tests/unit/local/renamed.spec.ts': 'export {}\n',
    'pkg/tests/unit/local/renamed.test.mts': 'export {}\n',
    'pkg/tests/unit/local/nested/deeper.test.ts': 'export {}\n',
    'pkg/tests/integration/pg/nested/kept.test.ts':
      "import { isolatedDatabase } from '../../../support/database.ts'\nexport default isolatedDatabase\n",
  })
  assert.deepEqual(rules(result).sort(), [
    'uncollected-test .tests/moved.test.ts',
    'uncollected-test src/colocated.test.ts',
    'uncollected-test tests/integration/pg/.draft/hidden.test.ts',
    'uncollected-test tests/policy/local/only-local.test.ts',
    'uncollected-test tests/support/database.test.ts',
    'uncollected-test tests/unit/local/coverage/moved.test.ts',
    'uncollected-test tests/unit/local/nested/deeper.test.ts',
    'uncollected-test tests/unit/local/renamed.spec.ts',
    'uncollected-test tests/unit/local/renamed.test.mts',
  ])
})

test('a package whose scripts run tests/policy accepts the policy kind', () => {
  const { PACKAGES } = require('../test-placement/check.cjs')
  for (const pkg of PACKAGES) {
    const scripts = JSON.parse(readFileSync(join(pkg.directory, 'package.json'), 'utf8')).scripts
    if (Object.values(scripts).some((script) => script.includes('tests/policy/'))) {
      assert.ok(pkg.kinds.includes('policy'), `${pkg.name} runs tests/policy but rejects it`)
    }
  }
})

test('every script the uncollected-test rule counts as CI is one a workflow runs', () => {
  const workflows = ['test.yml', 'intake-tests.yml']
    .map((name) => readFileSync(join(root, '.github/workflows', name), 'utf8'))
    .join('\n')
  for (const script of INTAKE_CI_SCRIPTS) {
    assert.ok(
      workflows.includes('pnpm --filter @invimport/intake-server ' + script + '\n') ||
        workflows.includes('=pnpm --filter @invimport/intake-server ' + script + '"\n') ||
        workflows.includes("script: '" + script + "'"),
      script,
    )
  }
  for (const script of CI_TEST_SCRIPTS) {
    const named =
      new RegExp(`pnpm --filter @invimport/[\\w-]+ ${script}$`, 'm').test(workflows) ||
      workflows.includes(`script: '${script}'`)
    assert.ok(named, script)
  }
})

test('concurrent cases in a frontend file are reported, directly or through support', () => {
  const directory = fixture({
    'frontend/package.json': '{}',
    'frontend/src/test/parallel.ts':
      "import { it } from 'vitest'\nexport const parallel = it.concurrent\n",
    'frontend/src/direct.test.tsx':
      "import { test } from 'vitest'\ntest.concurrent('a', () => {})\n",
    'frontend/src/suite.test.ts':
      "import { describe } from 'vitest'\ndescribe.concurrent('s', () => {})\n",
    'frontend/src/through-support.test.ts':
      "import { parallel } from '#/test/parallel.ts'\nparallel\n",
    'frontend/src/serial.test.ts': "import { test } from 'vitest'\ntest('a', () => {})\n",
  })
  try {
    const result = checkPackages([], { frontend: join(directory, 'frontend') })
    assert.deepEqual(result.findings.map((finding) => `${finding.rule} ${finding.file}`).sort(), [
      'concurrent-tests src/direct.test.tsx',
      'concurrent-tests src/suite.test.ts',
      'concurrent-tests src/through-support.test.ts',
    ])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('an unquoted recursive glob collects one level, as the shell expands it', () => {
  const result = checkFixture({
    'pkg/package.json': JSON.stringify({
      scripts: { test: 'tsx --test tests/unit/**/*.test.ts' },
    }),
    'pkg/tests/unit/local/shallow.test.ts': 'export {}\n',
    'pkg/tests/unit/local/nested/deep.test.ts': 'export {}\n',
  })
  assert.deepEqual(rules(result), ['uncollected-test tests/unit/local/nested/deep.test.ts'])
})

test("a placed test must be collected by its tier's script and no other", () => {
  const result = checkFixture({
    'pkg/package.json': JSON.stringify({
      scripts: {
        test: "tsx --test 'tests/**/*.test.ts' 'tests/**/*.spec.ts'",
        'test:pg': "tsx --test 'tests/integration/pg/**/*.test.ts'",
      },
    }),
    'pkg/tests/unit/local/fast.test.ts': 'export {}\n',
    'pkg/tests/integration/pg/renamed.spec.ts': 'export {}\n',
    'pkg/tests/integration/pg/db.test.ts':
      "import { isolatedDatabase } from '../../support/database.ts'\nexport default isolatedDatabase\n",
  })
  assert.deepEqual(rules(result).sort(), [
    'unknown-test-name tests/integration/pg/renamed.spec.ts',
    'wrong-tier-script tests/integration/pg/db.test.ts',
  ])
})

test('a worker-scoped fixture in a guarded frontend file is reported', () => {
  const directory = fixture({
    'frontend/package.json': '{}',
    'frontend/src/test/worker-fixture.ts':
      "import { test } from 'vitest'\nexport const it = test.extend({ shared: [async ({}, use) => use(1), { scope: 'worker' }] })\n",
    'frontend/src/direct.test.ts':
      "import { test } from 'vitest'\nexport const it = test.extend({ shared: [async ({}, use) => use(1), { scope: 'worker' }] })\n",
    'frontend/src/through-support.test.ts':
      "import { it } from '#/test/worker-fixture.ts'\nexport default it\n",
    'frontend/src/file-scope.test.ts':
      "import { test } from 'vitest'\nexport const it = test.extend({ shared: [async ({}, use) => use(1), { scope: 'file' }] })\n",
  })
  try {
    const result = checkPackages([], { frontend: join(directory, 'frontend') })
    assert.deepEqual(result.findings.map((finding) => `${finding.rule} ${finding.file}`).sort(), [
      'worker-fixture-in-guarded-file src/direct.test.ts',
      'worker-fixture-in-guarded-file src/through-support.test.ts',
    ])
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('the collection inventory counts .spec files, so an uncollected one fails', () => {
  const { compareCollection, inventory } = require('../test-placement/vitest-collection.cjs')
  const directory = fixture({
    'frontend/src/kept.test.ts': 'export {}\n',
    'frontend/src/renamed.spec.ts': 'export {}\n',
    'frontend/vite.config.test.ts': 'export {}\n',
    'frontend/node_modules/dep/a.test.ts': 'export {}\n',
    'frontend/dist/a.test.js': 'export {}\n',
    'frontend/.tests/moved.test.ts': 'export {}\n',
    'frontend/src/coverage/meter.test.ts': 'export {}\n',
  })
  try {
    const files = inventory(join(directory, 'frontend'))
    assert.deepEqual(files, [
      '.tests/moved.test.ts',
      'src/coverage/meter.test.ts',
      'src/kept.test.ts',
      'src/renamed.spec.ts',
      'vite.config.test.ts',
    ])
    const collected = [{ file: 'src/kept.test.ts', projectName: 'unit' }]
    const { problems } = compareCollection(files, collected, {
      projects: ['unit'],
      declaredEmpty: new Set(),
    })
    assert.equal(problems.length, 4)
    assert.match(problems.join('\n'), /\.tests\/moved\.test\.ts/)
    assert.match(problems.join('\n'), /src\/renamed\.spec\.ts/)
    assert.match(problems.join('\n'), /vite\.config\.test\.ts/)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('the static check reports a malformed allow comment', () => {
  const result = checkFixture({
    'pkg/tests/unit/local/split.test.ts': '// test-placement-allow: network\nexport {}\n',
  })
  assert.deepEqual(rules(result), [
    'malformed-allow tests/unit/local/split.test.ts line 1: test-placement-allow needs a capability and a reason on the same line',
  ])
  assert.deepEqual(result.allowances, [])
})

test('the repository passes its own check', () => {
  const run = spawnSync(process.execPath, [join(root, 'tooling/test-placement/check.cjs')], {
    cwd: root,
    encoding: 'utf8',
  })
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`)
})

// ESLint's fast feedback, on virtual files at real unit paths.

async function lintAt(cwd, config, filePath, source) {
  const { ESLint } = require('eslint')
  const eslint = new ESLint({ cwd, overrideConfigFile: config })
  const [result] = await eslint.lintText(source, { filePath })
  return result.messages.map((message) => message.ruleId)
}

const RUNTIME_SPAWN = "import { spawn } from 'node:child_process'\nexport const run = spawn\n"
const TYPE_ONLY_POOL = "import type { Pool } from 'pg'\nexport type Database = Pool\n"

test('ESLint flags a runtime child_process import in an intake unit file', async () => {
  const file = join(root, 'intake-server/src/agents/child.test.ts')
  const rules = await lintAt(root, join(root, 'eslint.config.mjs'), file, RUNTIME_SPAWN)
  assert.deepEqual(rules, ['@typescript-eslint/no-restricted-imports'])
})

test('ESLint allows a type-only pg import in an intake unit file', async () => {
  const file = join(root, 'intake-server/src/db/gate.test.ts')
  assert.deepEqual(await lintAt(root, join(root, 'eslint.config.mjs'), file, TYPE_ONLY_POOL), [])
})

test('ESLint leaves an intake integration file alone', async () => {
  const file = join(root, 'intake-server/src/agents/child.integration.test.ts')
  const rules = await lintAt(root, join(root, 'eslint.config.mjs'), file, RUNTIME_SPAWN)
  assert.ok(!rules.includes('@typescript-eslint/no-restricted-imports'), rules.join(', '))
})

test('intake unit and policy files allow pg stubs and refuse child imports by name', async () => {
  for (const file of ['intake-server/src/a/x.test.ts', 'intake-server/tests/a/x.policy.test.ts']) {
    const lint = (source) => lintAt(root, join(root, 'eslint.config.mjs'), join(root, file), source)
    assert.deepEqual(await lint(RUNTIME_SPAWN), ['@typescript-eslint/no-restricted-imports'])
    assert.deepEqual(await lint("import pg from 'pg'; export const client=pg"), [])
  }
})

test('intake source rules exclude colocated tests and reserve the fixture alias', async () => {
  const config = join(root, 'eslint.config.mjs')
  const lint = (file, source = "import '#test/fixtures/x.ts'") =>
    lintAt(root, config, join(intake, file), source)
  assert.deepEqual(await lint('src/a/x.integration.test.ts'), [])
  assert.ok((await lint('src/main.ts')).includes('no-restricted-imports'))
  assert.deepEqual(await lint('src/dev/fake-main.ts'), [])
  for (const source of [
    "void import('#test/support/paths.ts')",
    'void import(`#test/fixtures/${name}`)',
  ]) {
    assert.ok((await lint('src/main.ts', source)).includes('no-restricted-syntax'))
    assert.deepEqual(await lint('src/a/x.integration.test.ts', source), [])
    assert.deepEqual(await lint('src/dev/fake-main.ts', source), [])
  }
  assert.deepEqual(await lint('src/main.ts', "void import('#/config.ts')"), [])
})

// Typed linting needs a file on disk in the frontend project, so each probe writes its own.
async function lintFrontendUnit(t, source) {
  const frontend = join(root, 'frontend')
  const file = join(frontend, `src/placement-lint-probe-${process.pid}-${Date.now()}.test.ts`)
  writeFileSync(file, source)
  t.after(() => rmSync(file, { force: true }))
  return lintAt(frontend, join(frontend, 'eslint.config.js'), file, source)
}

test('ESLint flags a runtime pg import in a frontend unit file', async (t) => {
  const rules = await lintFrontendUnit(t, "import pg from 'pg'\nexport const client = pg\n")
  assert.ok(rules.includes('@typescript-eslint/no-restricted-imports'), rules.join(', '))
})

test('ESLint allows a type-only pg import in a frontend unit file', async (t) => {
  const rules = await lintFrontendUnit(t, TYPE_ONLY_POOL)
  // A parse error has no rule id; the file must have been linted.
  assert.ok(!rules.includes(null), 'the probe file did not parse')
  assert.ok(!rules.includes('@typescript-eslint/no-restricted-imports'), rules.join(', '))
})

test('lint:tests runs the frontend placement rule on frontend unit files', () => {
  const scripts = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts
  const frontend = JSON.parse(readFileSync(join(root, 'frontend/package.json'), 'utf8')).scripts
  assert.match(scripts['lint:tests'], /pnpm --filter @invimport\/frontend lint:tests(?:\s|$)/)
  assert.equal(frontend['lint:tests'], "eslint --max-warnings 0 'src/**/*.test.ts'")
  assert.deepEqual(frontendUnitTestFiles, ['src/**/*.test.ts'])
})

// The frontend's Vitest collection.

const { compareCollection } = require('../test-placement/vitest-collection.cjs')

const PROJECT_OPTIONS = {
  projects: ['unit', 'component', 'policy'],
  declaredEmpty: new Set(['policy']),
}

test('every file collected once by a known project passes', () => {
  const result = compareCollection(
    ['src/a.test.ts', 'src/B.test.tsx'],
    [
      { file: 'src/a.test.ts', projectName: 'unit' },
      { file: 'src/B.test.tsx', projectName: 'component' },
    ],
    PROJECT_OPTIONS,
  )
  assert.deepEqual(result.problems, [])
})

test('a missing, doubled or stray file fails the collection', () => {
  const result = compareCollection(
    ['src/a.test.ts', 'src/B.test.tsx', 'src/c.test.ts'],
    [
      { file: 'src/a.test.ts', projectName: 'unit' },
      { file: 'src/a.test.ts', projectName: 'component' },
      { file: 'src/B.test.tsx', projectName: 'component' },
      { file: 'src/helper.ts', projectName: 'unit' },
    ],
    PROJECT_OPTIONS,
  )
  assert.deepEqual(result.problems, [
    'collected by 2 projects (unit, component): src/a.test.ts',
    'not collected: src/c.test.ts',
    'collected but not a test file: src/helper.ts',
  ])
})

test('an unexpectedly empty project fails, a declared empty one passes', () => {
  const result = compareCollection(
    ['src/a.test.ts'],
    [{ file: 'src/a.test.ts', projectName: 'unit' }],
    PROJECT_OPTIONS,
  )
  assert.deepEqual(result.problems, ['project collected nothing: component'])
})

// The guard under Vitest: a probe file run by the real `unit` project config.

function runVitestProbe(source, { project = 'unit' } = {}) {
  const frontend = join(root, 'frontend')
  const scripts = project === 'scripts'
  const suffixes = { scripts: 'test.mjs', 'unit-dom': 'dom.test.ts', policy: 'policy.test.ts' }
  const suffix = suffixes[project] ?? 'test.ts'
  const name = `placement-probe-${process.pid}-${Date.now()}.${suffix}`
  const relativeFile = `${scripts ? 'scripts' : 'src'}/${name}`
  const file = join(frontend, relativeFile)
  const reportDirectory = mkdtempSync(join(tmpdir(), 'placement-probe-report-'))
  const reportFile = join(reportDirectory, 'report.json')
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  writeFileSync(file, source)
  try {
    const run = spawnSync(
      join(frontend, 'node_modules/.bin/vitest'),
      [
        'run',
        '--project',
        project,
        '--reporter=json',
        `--outputFile.json=${reportFile}`,
        relativeFile,
      ],
      { cwd: frontend, env, encoding: 'utf8', timeout: 120_000 },
    )
    const report = JSON.parse(readFileSync(reportFile, 'utf8'))
    const messages = report.testResults.flatMap((result) => [
      result.message ?? '',
      ...result.assertionResults.flatMap((assertion) => assertion.failureMessages),
    ])
    return {
      status: run.status,
      report,
      output: `${run.stdout}\n${run.stderr}\n${messages.join('\n')}`,
    }
  } finally {
    rmSync(file, { force: true })
    rmSync(reportDirectory, { recursive: true, force: true })
  }
}

test('Vitest unit files fail on a write the code under test catches', () => {
  const { status, report, output } = runVitestProbe(`
import { test } from 'vitest'
import { writeFileSync } from 'node:fs'

test('swallows a blocked write', () => {
  try {
    writeFileSync('/tmp/placement-probe-should-not-exist', 'x')
  } catch {
    // swallowed on purpose
  }
})
`)
  assert.equal(report.numTotalTests, 1, output)
  assert.notEqual(status, 0, output)
  assert.match(output, /test_placement_guard: fs-write/)
})

test('Vitest policy files fail on a file write, and may read source', () => {
  const write = runVitestProbe(
    `
import { test } from 'vitest'
import { writeFileSync } from 'node:fs'

test('writes', () => {
  try {
    writeFileSync('/tmp/placement-probe-should-not-exist', 'x')
  } catch {
    // swallowed on purpose
  }
})
`,
    { project: 'policy' },
  )
  assert.equal(write.report.numTotalTests, 1, write.output)
  assert.notEqual(write.status, 0, write.output)
  assert.match(write.output, /test_placement_guard: fs-write/)

  const read = runVitestProbe(
    `
import { expect, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

test('reads the page', () => {
  expect(readFileSync(join(__dirname, '..', 'index.html'), 'utf8')).toContain('<script')
})
`,
    { project: 'policy' },
  )
  assert.equal(read.status, 0, read.output)
  assert.equal(read.report.numPassedTests, 1, read.output)
})

test('Vitest unit files fail on a socket', () => {
  const { status, output } = runVitestProbe(`
import { test } from 'vitest'

test('connects', async () => {
  await fetch('http://127.0.0.1:45678/').catch(() => undefined)
})
`)
  assert.notEqual(status, 0, output)
  assert.match(output, /test_placement_guard: network/)
})

const SWALLOWED_WRITE = `try {
    writeFileSync('/tmp/placement-probe-should-not-exist', 'x')
  } catch {
    // swallowed on purpose
  }`

test('Vitest: an expected failure does not absorb a violation', () => {
  const { status, output } = runVitestProbe(`
import { test } from 'vitest'
import { writeFileSync } from 'node:fs'

test.fails('fails as expected', () => {
  ${SWALLOWED_WRITE}
  throw new Error('expected')
})
`)
  assert.notEqual(status, 0, output)
  assert.match(output, /test_placement_guard: fs-write/)
})

test('Vitest: a retry that passes does not clear a violation', () => {
  const { status, output } = runVitestProbe(`
import { test } from 'vitest'
import { writeFileSync } from 'node:fs'

let attempts = 0
test('passes on retry', { retry: 1 }, () => {
  attempts += 1
  if (attempts === 1) {
    ${SWALLOWED_WRITE}
    throw new Error('first attempt')
  }
})
`)
  assert.notEqual(status, 0, output)
  assert.match(output, /test_placement_guard: fs-write/)
})

test('Vitest: a beforeAll cleanup is still guarded', () => {
  const { status, output } = runVitestProbe(`
import { beforeAll, test } from 'vitest'
import { writeFileSync } from 'node:fs'

beforeAll(() => () => {
  ${SWALLOWED_WRITE}
})

test('passes', () => {})
`)
  assert.notEqual(status, 0, output)
  assert.match(output, /test_placement_guard: fs-write/)
})

test('Vitest: file-scoped fixture teardown is still guarded', () => {
  const { status, output } = runVitestProbe(`
import { test as base } from 'vitest'
import { writeFileSync } from 'node:fs'

const test = base.extend({
  resource: [
    async ({}, use) => {
      await use('r')
      ${SWALLOWED_WRITE}
    },
    { scope: 'file' },
  ],
})

test('uses the resource', ({ resource }) => {
  void resource
})
`)
  assert.notEqual(status, 0, output)
  assert.match(output, /test_placement_guard: fs-write/)
})

test('Vitest: the end of an aroundAll hook is still guarded', () => {
  const { status, output } = runVitestProbe(`
import { aroundAll, test } from 'vitest'
import { writeFileSync } from 'node:fs'

aroundAll(async (runSuite) => {
  await runSuite()
  ${SWALLOWED_WRITE}
})

test('passes', () => {})
`)
  assert.notEqual(status, 0, output)
  assert.match(output, /test_placement_guard: fs-write/)
})

test('Vitest: a violation at collection fails a file whose tests are all skipped', () => {
  const { status, output } = runVitestProbe(`
import { test } from 'vitest'
import { writeFileSync } from 'node:fs'

${SWALLOWED_WRITE.replace(/^  /gm, '')}

test.skip('skipped', () => {})
`)
  assert.notEqual(status, 0, output)
  assert.match(output, /test_placement_guard: fs-write/)
})

test('Vitest: a fixture still sees the stub while it tears down; the next test does not', () => {
  const { status, output } = runVitestProbe(`
import { expect, test as base, vi } from 'vitest'

const test = base.extend({
  client: async ({}, use) => {
    await use('fixture')
    if (!('placementProbeClient' in globalThis)) {
      throw new Error('the stub was gone before the fixture tore down')
    }
  },
})

test('stubs a client', ({ client }) => {
  void client
  vi.stubGlobal('placementProbeClient', {})
})

test('starts clean', () => {
  expect('placementProbeClient' in globalThis).toBe(false)
})
`)
  assert.equal(status, 0, output)
})

test('Vitest: a test skipped while it runs has its stubs restored after its teardown', () => {
  const { status, output } = runVitestProbe(`
import { afterAll, test as base, vi } from 'vitest'

const test = base.extend({
  client: async ({}, use) => {
    await use('fixture')
    if (!('placementProbeSkipped' in globalThis)) {
      throw new Error('the stub was gone before the fixture tore down')
    }
  },
})

test('stubs, then skips', ({ client, skip }) => {
  void client
  vi.stubGlobal('placementProbeSkipped', {})
  skip('prerequisite missing')
})

afterAll(() => {
  if ('placementProbeSkipped' in globalThis) {
    throw new Error('the skipped test kept its stub')
  }
})
`)
  assert.equal(status, 0, output)
})

test('Vitest: a spy on a stubbed global cannot outlive its test, in either order', () => {
  const { status, report, output } = runVitestProbe(`
import { afterAll, expect, test, vi } from 'vitest'

const original = globalThis.fetch
const fake = async () => new Response('fake')

test('stubs, then spies', () => {
  vi.stubGlobal('fetch', fake)
  vi.spyOn(globalThis, 'fetch')
})

test('sees the real fetch after a stub then a spy', () => {
  expect(globalThis.fetch).toBe(original)
  vi.spyOn(globalThis, 'fetch')
  vi.stubGlobal('fetch', fake)
})

test('sees the real fetch after a spy then a stub', () => {
  expect(globalThis.fetch).toBe(original)
  vi.stubGlobal('placementProbeAdded', fake)
  vi.spyOn(globalThis, 'placementProbeAdded')
})

afterAll(() => {
  if (globalThis.fetch !== original) {
    throw new Error('a stubbed fetch outlived the last test')
  }
  if ('placementProbeAdded' in globalThis) {
    throw new Error('an added global outlived its test')
  }
})
`)
  assert.equal(status, 0, output)
  assert.equal(report.numPassedTests, 3, output)
})

test('Vitest: getter and setter spies on one property are both restored', () => {
  const { status, report, output } = runVitestProbe(`
import { afterAll, test, vi } from 'vitest'

let stored = 'real'
const settings = {
  get value() {
    return stored
  },
  set value(next) {
    stored = next
  },
}
const original = Object.getOwnPropertyDescriptor(settings, 'value')

test('spies on the getter, then the setter', () => {
  vi.spyOn(settings, 'value', 'get').mockReturnValue('stubbed')
  vi.spyOn(settings, 'value', 'set')
})

afterAll(() => {
  const now = Object.getOwnPropertyDescriptor(settings, 'value')
  if (now.get !== original.get || now.set !== original.set || settings.value !== 'real') {
    throw new Error('an accessor spy outlived its test')
  }
})
`)
  assert.equal(status, 0, output)
  assert.equal(report.numPassedTests, 1, output)
})

test('Vitest: a property spied on under two spellings is restored once', () => {
  const { status, report, output } = runVitestProbe(`
import { afterAll, test, vi } from 'vitest'

let stored = 'real'
const items = []
Object.defineProperty(items, 0, {
  configurable: true,
  get: () => stored,
  set: (next) => {
    stored = next
  },
})
const original = Object.getOwnPropertyDescriptor(items, 0)

test('spies on the getter by number, then the setter by string', () => {
  vi.spyOn(items, 0, 'get').mockReturnValue('stubbed')
  vi.spyOn(items, '0', 'set')
})

afterAll(() => {
  const now = Object.getOwnPropertyDescriptor(items, 0)
  if (now.get !== original.get || now.set !== original.set || items[0] !== 'real') {
    throw new Error('an accessor spy outlived its test')
  }
})
`)
  assert.equal(status, 0, output)
  assert.equal(report.numPassedTests, 1, output)
})

test('Vitest: a spy on a fake timer does not bring the fake clock back after teardown', () => {
  const source = `
import { afterAll, afterEach, beforeEach, expect, test, vi } from 'vitest'

const realSetTimeout = globalThis.setTimeout

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

test('spies on the fake clock', () => {
  vi.spyOn(globalThis, 'setTimeout')
  vi.spyOn(globalThis, 'clearTimeout')
})

test('starts on a fresh fake clock and still sees real timers once it ends', () => {
  vi.useRealTimers()
  expect(globalThis.setTimeout).toBe(realSetTimeout)
  vi.useFakeTimers()
})

afterAll(() => {
  if (globalThis.setTimeout !== realSetTimeout || vi.isFakeTimers()) {
    throw new Error('a fake clock outlived its teardown')
  }
})
`
  for (const project of ['unit', 'unit-dom']) {
    const { status, report, output } = runVitestProbe(source, { project })
    assert.equal(status, 0, `${project}: ${output}`)
    assert.equal(report.numPassedTests, 2, `${project}: ${output}`)
  }
})

test('Vitest: a guarded call made from inside an assertion is still refused', () => {
  const { status, output } = runVitestProbe(`
import { expect, test } from 'vitest'
import { rmSync } from 'node:fs'

test('expects a bound removal to throw', () => {
  const remove = rmSync.bind(null, '/tmp/placement-probe-does-not-exist')
  expect(remove).toThrow(expect.objectContaining({ code: 'ENOENT' }))
})
`)
  assert.notEqual(status, 0, output)
  assert.match(output, /test_placement_guard: fs-write/)
})

test('Vitest: cases asking to run concurrently fail the file, whatever the syntax', () => {
  const { status, output } = runVitestProbe(`
import { test } from 'vitest'

test('first', { concurrent: true }, () => {})
test('second', { concurrent: true }, () => {})
`)
  assert.notEqual(status, 0, output)
  assert.match(output, /concurrent tests are not allowed here: first, second/)
})

test('Vitest scripts project: stubs are restored after the last test, and concurrency fails', () => {
  const restored = runVitestProbe(
    `
import { afterAll, test, vi } from 'vitest'

test('stubs an environment variable', () => {
  vi.stubEnv('PLACEMENT_PROBE_ENV', 'stubbed')
})

afterAll(() => {
  if (process.env.PLACEMENT_PROBE_ENV !== undefined) {
    throw new Error('the stub outlived its test')
  }
})
`,
    { project: 'scripts' },
  )
  assert.equal(restored.status, 0, restored.output)
  const concurrent = runVitestProbe(
    `
import { test } from 'vitest'

test('first', { concurrent: true }, () => {})
test('second', { concurrent: true }, () => {})
`,
    { project: 'scripts' },
  )
  assert.notEqual(concurrent.status, 0, concurrent.output)
  assert.match(concurrent.output, /concurrent tests are not allowed here/)
})

test('Vitest unit-dom: a synchronous XHR cannot start a worker past the guard', () => {
  // jsdom runs synchronous XHR on a worker, through the constructor it saved when it loaded.
  const { status, output } = runVitestProbe(
    `
import { test } from 'vitest'

test('sends a synchronous request', () => {
  const request = new XMLHttpRequest()
  try {
    request.open('GET', 'data:text/plain,hello', false)
    request.send()
  } catch {
    // swallowed on purpose
  }
})
`,
    { project: 'unit-dom' },
  )
  assert.notEqual(status, 0, output)
  assert.match(output, /test_placement_guard: process/)
})

test('Vitest: a stub aroundEach installs lasts through the test and is gone before the next', () => {
  const { status, output } = runVitestProbe(`
import { aroundEach, expect, test, vi } from 'vitest'

let first = true
aroundEach(async (runTest) => {
  if (first) {
    first = false
    vi.stubGlobal('placementProbeAround', 'stubbed')
  }
  await runTest()
})

test('sees the stub', () => {
  expect(globalThis.placementProbeAround).toBe('stubbed')
})

test('starts clean', () => {
  expect('placementProbeAround' in globalThis).toBe(false)
})
`)
  assert.equal(status, 0, output)
})

test("Vitest: a test's own Vite transform cannot start esbuild past the guard", () => {
  // Every file here is itself transformed by Vite for the runner, which must still work.
  const { status, output } = runVitestProbe(`
import { test } from 'vitest'
import { transformWithEsbuild } from 'vite'

test('transforms a string with Vite', async () => {
  await transformWithEsbuild('const a: number = 1', 'a.ts').catch(() => undefined)
})
`)
  assert.notEqual(status, 0, output)
  assert.match(output, /test_placement_guard: process/)
})

test('Vitest: a stub set in the last test is gone before the file ends', () => {
  const { status, output } = runVitestProbe(`
import { afterAll, test, vi } from 'vitest'

test('stubs a global', () => {
  vi.stubGlobal('placementProbeValue', 1)
})

afterAll(() => {
  if ('placementProbeValue' in globalThis) {
    throw new Error('the stub outlived its test')
  }
})
`)
  assert.equal(status, 0, output)
})

test('Vitest unit files that only compute pass', () => {
  const { status, report, output } = runVitestProbe(`
import { expect, test } from 'vitest'

test('adds', () => {
  expect(1 + 1).toBe(2)
})
`)
  assert.equal(status, 0, output)
  assert.equal(report.numPassedTests, 1, output)
})
