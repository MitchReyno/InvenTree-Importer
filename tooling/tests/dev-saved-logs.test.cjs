const test = require('node:test')
const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  readlink,
  stat,
  symlink,
  writeFile,
} = require('node:fs/promises')
const { basename, join, resolve } = require('node:path')
const { tmpdir } = require('node:os')
const { launch } = require('../dev/process.cjs')
const { createLineWriter } = require('../dev/log-format.cjs')
const { redactChildLine, INTERFACE_LINES } = require('../dev/line-redaction.cjs')
const { openSavedLogs, MAX_SERVICE_LOG_BYTES } = require('../dev/saved-logs.cjs')

const repository = resolve(__dirname, '../..')
const intakeRequire = createRequire(join(repository, 'intake-server/package.json'))
const { LogRedactor } = intakeRequire('#/redaction/log-redaction.ts')

const API_KEY = 'dev-api-key-7f3c91d2'
const BEARER = 'b3ar3rT0kenValue0123456789'
const INVENTREE_TOKEN = 'inv-0a1b2c3d4e5f6a7b8c9d-20271231'
/** An owner record of a long-finished run. */
const FINISHED_OWNER = JSON.stringify({
  pid: 1,
  started_at: '2026-01-01T00:00:00.000Z',
  ended_at: '2026-01-01T00:01:00.000Z',
})

// TODO(#858): fixtures are never removed.
async function temporary(prefix) {
  return mkdtemp(join(tmpdir(), prefix))
}

/** A clock that starts at a fixed instant and moves a minute on each read. */
function steppingClock(start = Date.UTC(2026, 11, 14, 9, 0, 0)) {
  let at = start
  return () => {
    const now = new Date(at)
    at += 60_000
    return now
  }
}

/** Saved logs in a temporary state directory, with warnings collected. */
async function savedLogs(options = {}) {
  const state = options.stateDirectory ?? (await temporary('dev-logs-state-'))
  const warnings = []
  const logs = await openSavedLogs({
    stateDirectory: state,
    repository: options.repository ?? (await temporary('dev-logs-repo-')),
    warn: (line) => warnings.push(line),
    now: options.now ?? steppingClock(),
    ...options,
  })
  return { state, logs, warnings, root: join(state, 'dev-logs') }
}

async function runDirectories(root) {
  return (await readdir(root)).filter((name) => name.startsWith('run-')).sort()
}

/** Captures what `launch` prints to the terminal while `body` runs. */
async function terminal(body) {
  const printed = []
  const write = process.stdout.write
  process.stdout.write = (chunk, ...rest) => {
    printed.push(String(chunk))
    return write.call(process.stdout, '', ...rest)
  }
  try {
    await body()
  } finally {
    process.stdout.write = write
  }
  return printed.join('')
}

/** Runs a child that prints `script`'s output, saving it under `name`. */
async function launchSaved(logs, name, script, redactor = new LogRedactor()) {
  const child = launch(
    name,
    process.execPath,
    ['-e', script],
    { env: { PATH: process.env.PATH }, redactor, log: logs.sink(name) },
    () => false,
  )
  await child.exited
  return child
}

test('each service saves its lines under its own name, owner-only, with the owner record finished on stop', async () => {
  const { logs, root } = await savedLogs()
  await launchSaved(logs, 'agents', 'console.log("first line");console.error("second line")')
  await launchSaved(logs, 'api', 'console.log("api line")')
  const run = logs.runDirectory
  await logs.finish()

  assert.equal((await stat(root)).mode & 0o777, 0o700)
  assert.equal((await stat(run)).mode & 0o777, 0o700)
  for (const name of ['agents.log', 'api.log', 'owner']) {
    assert.equal((await stat(join(run, name))).mode & 0o777, 0o600, name)
  }
  assert.equal(await readFile(join(run, 'agents.log'), 'utf8'), 'first line\nsecond line\n')
  assert.equal(await readFile(join(run, 'api.log'), 'utf8'), 'api line\n')
  const owner = JSON.parse(await readFile(join(run, 'owner'), 'utf8'))
  assert.equal(owner.pid, process.pid)
  assert.equal(typeof owner.started_at, 'string')
  assert.equal(typeof owner.ended_at, 'string')
})

test('a crashed worker leaves every line it wrote, including its final failure record', async () => {
  const { logs } = await savedLogs()
  const record = JSON.stringify({
    time: '2026-12-14T09:00:00.000Z',
    level: 'error',
    role: 'agents',
    event: 'session_worker_stopped',
    error: { type: 'UnexpectedError', cause: { type: 'Error', message: 'lost the pool' } },
  })
  await launchSaved(
    logs,
    'agents',
    `console.log("starting");process.stderr.write(${JSON.stringify(record)}+"\\n");process.exit(1)`,
  )
  const saved = await readFile(join(logs.runDirectory, 'agents.log'), 'utf8')
  await logs.finish()
  assert.equal(saved, `starting\n${record}\n`)
})

test('a raw line with the env file API key, a Bearer header and an InvenTree token is printed and saved redacted', async () => {
  const { logs } = await savedLogs()
  const line = `fetch failed key=${API_KEY} Authorization: Bearer ${BEARER} token ${INVENTREE_TOKEN}`
  // The launcher registers what its children get, as it does for the env file's values.
  const redactor = new LogRedactor([{ value: API_KEY, kind: 'api key' }])
  const printed = await terminal(() =>
    launchSaved(logs, 'api', `console.log(${JSON.stringify(line)})`, redactor),
  )
  const saved = await readFile(join(logs.runDirectory, 'api.log'), 'utf8')
  await logs.finish()
  for (const output of [printed, saved]) {
    for (const secret of [API_KEY, BEARER, INVENTREE_TOKEN]) {
      assert.equal(output.includes(secret), false, `${secret} in ${output}`)
    }
    assert.match(output, /\[redacted: api key\]/)
    assert.match(output, /\[redacted: bearer token\]/)
    assert.match(output, /\[redacted: inventory token\]/)
    assert.match(output, /fetch failed key=/)
  }
})

test('a credential in a child environment is registered before the child starts', async () => {
  const { logs } = await savedLogs()
  const redactor = new LogRedactor()
  const child = launch(
    'api',
    process.execPath,
    ['-e', 'console.log("using " + process.env.INTAKE_DEV_API_KEY)'],
    {
      env: { PATH: process.env.PATH, INTAKE_DEV_API_KEY: API_KEY },
      redactor,
      log: logs.sink('api'),
    },
    () => false,
  )
  await child.exited
  const saved = await readFile(join(logs.runDirectory, 'api.log'), 'utf8')
  await logs.finish()
  assert.equal(saved, 'using [redacted: api key]\n')
})

test('a 20,000-character line is redacted whole across the old cut, and a line over the cap becomes the marker', async () => {
  const { logs } = await savedLogs()
  // The token straddles character 8,192, where an earlier writer cut long lines.
  const prefix = 'x'.repeat(8192 - 10)
  const long = `${prefix} Bearer ${BEARER} ${'y'.repeat(20_000 - prefix.length - BEARER.length - 9)}`
  const over = 'z'.repeat(1024 * 1024 + 5)
  const script = `console.log(${JSON.stringify(long)});process.stdout.write("z".repeat(${over.length})+"\\n");console.log("after")`
  const printed = await terminal(() => launchSaved(logs, 'api', script))
  const saved = await readFile(join(logs.runDirectory, 'api.log'), 'utf8')
  await logs.finish()
  const lines = saved.split('\n')
  assert.equal(lines.length, 4)
  assert.equal(lines[0].includes(BEARER), false)
  assert.match(lines[0], /Bearer \[redacted: bearer token\] y+$/)
  assert.equal(lines[1], `[dev] line over 1 MiB discarded (${over.length} bytes)`)
  assert.equal(lines[2], 'after')
  assert.equal(printed.includes(BEARER), false)
  assert.equal(printed.includes('zzzz'), false)
  assert.match(printed, /line over 1 MiB discarded/)
})

test('the line writer holds a line up to its cap and discards a longer one whole', () => {
  const lines = []
  const discarded = []
  const writer = createLineWriter((line) => lines.push(line), {
    maxLineBytes: 12,
    onDiscard: (bytes) => discarded.push(bytes),
  })
  writer.push('DEV_')
  writer.push('UI_READY\nshort\n')
  assert.deepEqual(lines, ['DEV_UI_READY', 'short'])
  // Past the cap with no newline yet: dropped as it arrives, reported when the line ends.
  writer.push('123456789abcd')
  assert.deepEqual(discarded, [])
  writer.push('e\nok\n')
  assert.deepEqual(discarded, [14])
  assert.deepEqual(lines, ['DEV_UI_READY', 'short', 'ok'])
  // Bytes, not characters: five three-byte characters are fifteen bytes.
  writer.push('€€€€€\n')
  assert.deepEqual(discarded, [14, 15])
  writer.push('tail')
  writer.flush()
  assert.deepEqual(lines, ['DEV_UI_READY', 'short', 'ok', 'tail'])
  writer.push('0123456789abc')
  writer.flush()
  assert.deepEqual(discarded, [14, 15, 13])
})

test('a JSON line with an escaped control character stays valid JSON after its token is redacted', () => {
  const redactor = new LogRedactor()
  const line = JSON.stringify({
    event: 'library_print',
    detail: `\u0001 sent Authorization: Bearer ${BEARER}`,
  })
  const redacted = redactChildLine(line, redactor)
  const record = JSON.parse(redacted)
  assert.equal(record.event, 'library_print')
  assert.equal(record.detail, '\u0001 sent Authorization: Bearer [redacted: bearer token]')
  assert.equal(/[\u0000-\u001f]/.test(redacted), false)
})

test('a line with nothing to redact is kept byte for byte', () => {
  const redactor = new LogRedactor()
  const line = '{"event":"target_health",  "elapsedMs":1.50}'
  assert.equal(redactChildLine(line, redactor), line)
  assert.equal(redactChildLine('plain prose', redactor), 'plain prose')
})

test('a registered key equal to "ready" leaves the interface lines and envelope values alone but redacts dynamic values', async () => {
  const redactor = new LogRedactor([{ value: 'ready', kind: 'api key' }])
  const runnerReady = 'Bench Intake manual runner ready (owned-disposable).'
  const webReady = '{"event":"web_ready","mode":"restricted_local","web":"available"}'
  for (const line of [runnerReady, webReady, ...INTERFACE_LINES]) {
    assert.equal(redactChildLine(line, redactor), line)
  }
  const dynamic = JSON.stringify({ event: 'ready', level: 'info', role: 'ready', state: 'ready' })
  assert.deepEqual(JSON.parse(redactChildLine(dynamic, redactor)), {
    event: 'ready',
    level: 'info',
    role: 'ready',
    state: '[redacted: api key]',
  })
  assert.equal(redactChildLine('worker ready soon', redactor), 'worker [redacted: api key] soon')

  const { logs } = await savedLogs()
  const script = `console.log(${JSON.stringify(runnerReady)});console.log(${JSON.stringify(webReady)});console.log("state ready")`
  const printed = await terminal(() => launchSaved(logs, 'apply', script, redactor))
  const saved = await readFile(join(logs.runDirectory, 'apply.log'), 'utf8')
  await logs.finish()
  assert.equal(saved, `${runnerReady}\n${webReady}\nstate [redacted: api key]\n`)
  assert.match(printed, /manual runner ready \(owned-disposable\)/)
  assert.match(printed, /web ready/)
})

test('every interface line the launcher passes unchanged is one a service writes', async () => {
  const sources = await Promise.all(
    [
      'intake-server/src/dev/fake-main.ts',
      'intake-server/src/dev/media-main.ts',
      'intake-server/src/dev/processing-main.ts',
      'intake-server/src/media/render-worker-main.ts',
      'intake-server/src/agents/worker-main.ts',
      'intake-server/src/agents/session/session-worker-main.ts',
      'tooling/dev/ui.cjs',
      'tooling/dev/tailnet.cjs',
    ].map((file) => readFile(join(repository, file), 'utf8')),
  )
  const text = sources.join('\n')
  for (const line of INTERFACE_LINES) {
    assert.equal(text.includes(line), true, line)
  }
})

test('eleven clean stops keep ten runs; a live run, an ownerless run and a symlinked entry are left alone', async () => {
  const state = await temporary('dev-logs-retention-')
  const root = join(state, 'dev-logs')
  await mkdir(root, { mode: 0o700 })
  // An older run whose launcher is still alive: this process.
  const live = join(root, 'run-20261214T080000Z-live01')
  await mkdir(live, { mode: 0o700 })
  await writeFile(
    join(live, 'owner'),
    JSON.stringify({ pid: process.pid, started_at: '2026-12-14T08:00:00.000Z' }),
    { mode: 0o600 },
  )
  // A run nothing proves this launcher made.
  const ownerless = join(root, 'run-20261214T080100Z-nowner')
  await mkdir(ownerless, { mode: 0o700 })
  // A run whose owner is a symlink to a finished record.
  const linkedOwner = join(root, 'run-20261214T080200Z-lnkown')
  await mkdir(linkedOwner, { mode: 0o700 })
  const finishedRecord = join(state, 'finished-owner')
  await writeFile(
    finishedRecord,
    JSON.stringify({ pid: 1, started_at: '2026-12-14T07:00:00.000Z', ended_at: 'x' }),
  )
  await symlink(finishedRecord, join(linkedOwner, 'owner'))
  // A run entry that is a symlink to another directory.
  const elsewhere = await temporary('dev-logs-elsewhere-')
  await writeFile(join(elsewhere, 'keep.txt'), 'kept')
  await writeFile(join(elsewhere, 'owner'), FINISHED_OWNER, { mode: 0o600 })
  const linkedRun = join(root, 'run-20261214T080300Z-symlnk')
  await symlink(elsewhere, linkedRun)

  const clock = steppingClock()
  let warnings = []
  for (let index = 0; index < 11; index += 1) {
    const opened = await savedLogs({ stateDirectory: state, now: clock })
    warnings = opened.warnings
    await opened.logs.finish()
  }
  const runs = await runDirectories(root)
  const finished = runs.filter((name) => name.startsWith('run-20261214T09'))
  assert.equal(finished.length, 10, runs.join(' '))
  // The first of the eleven is the one removed.
  assert.equal(
    finished.some((name) => name.startsWith('run-20261214T090000Z-')),
    false,
  )
  for (const kept of [live, ownerless, linkedOwner, linkedRun]) {
    await lstat(kept)
  }
  assert.equal(await readlink(linkedRun), elsewhere)
  assert.equal(await readFile(join(elsewhere, 'keep.txt'), 'utf8'), 'kept')
  const ownerlessWarnings = warnings.filter((line) => line.includes('run-20261214T080100Z-nowner'))
  assert.equal(ownerlessWarnings.length, 1, warnings.join('\n'))
  assert.equal(
    warnings.some((line) => line.includes('run-20261214T080200Z-lnkown')),
    true,
    warnings.join('\n'),
  )
})

test('a run whose launcher is gone counts as finished without an end time', async () => {
  const state = await temporary('dev-logs-gone-')
  const root = join(state, 'dev-logs')
  await mkdir(root, { mode: 0o700 })
  const gone = join(root, 'run-20261214T070000Z-gone01')
  await mkdir(gone, { mode: 0o700 })
  await writeFile(
    join(gone, 'owner'),
    JSON.stringify({ pid: 999_999, started_at: '2026-12-14T07:00:00.000Z' }),
    { mode: 0o600 },
  )
  const opened = await savedLogs({ stateDirectory: state, keep: 1, isAlive: () => false })
  await opened.logs.finish()
  assert.deepEqual(
    (await runDirectories(root)).map((name) => name.startsWith('run-20261214T09')),
    [true],
  )
})

test('a service log stops at the cap with one truncation line', async () => {
  const { logs } = await savedLogs({ maxBytes: 20 })
  const sink = logs.sink('media')
  sink.write('0123456789')
  sink.write('abcdefghij')
  sink.write('more')
  sink.write('still more')
  await logs.finish()
  assert.equal(MAX_SERVICE_LOG_BYTES, 20 * 1024 * 1024)
  assert.equal(
    await readFile(join(logs.runDirectory, 'media.log'), 'utf8'),
    '0123456789\n{"event":"dev_log_truncated"}\n',
  )
})

test('a relaunched service appends to its file and shares its cap', async () => {
  const { logs } = await savedLogs({ maxBytes: 30 })
  await launchSaved(logs, 'api', 'console.log("first start")')
  await launchSaved(logs, 'api', 'console.log("second start")')
  await launchSaved(logs, 'api', 'console.log("third start")')
  await logs.finish()
  assert.equal(
    await readFile(join(logs.runDirectory, 'api.log'), 'utf8'),
    'first start\nsecond start\n{"event":"dev_log_truncated"}\n',
  )
})

test('a service name that is not a plain word saves nothing', async () => {
  const { logs } = await savedLogs()
  logs.sink('../escape').write('line')
  await logs.finish()
  assert.deepEqual((await readdir(logs.runDirectory)).sort(), ['owner'])
})

test('a state directory reached through a symlink into the repository saves nothing, with one warning', async () => {
  const repo = await temporary('dev-logs-checkout-')
  await mkdir(join(repo, 'inner'))
  const outside = await temporary('dev-logs-link-')
  const link = join(outside, 'state-link')
  await symlink(join(repo, 'inner'), link)
  const { logs, warnings } = await savedLogs({ stateDirectory: link, repository: repo })
  logs.sink('api').write('line')
  await logs.finish()
  assert.equal(warnings.length, 1, warnings.join('\n'))
  assert.match(warnings[0], /inside the checkout/)
  assert.deepEqual(await readdir(join(repo, 'inner')), [])
  assert.equal(logs.runDirectory, undefined)
})

test('an unwritable log root warns once and the service still runs', async () => {
  const state = await temporary('dev-logs-readonly-')
  await mkdir(join(state, 'dev-logs'), { mode: 0o700 })
  await chmod(join(state, 'dev-logs'), 0o500)
  try {
    const { logs, warnings } = await savedLogs({ stateDirectory: state })
    const child = await launchSaved(logs, 'api', 'console.log("still runs")')
    await logs.finish()
    assert.equal((await child.exited).code, 0)
    assert.equal(warnings.length, 1, warnings.join('\n'))
    assert.match(warnings[0], /not saved/)
    assert.deepEqual(await readdir(join(state, 'dev-logs')), [])
  } finally {
    await chmod(join(state, 'dev-logs'), 0o700)
  }
})

test('an unwritable state directory warns once', async () => {
  const state = await temporary('dev-logs-nostate-')
  await chmod(state, 0o500)
  try {
    const { logs, warnings } = await savedLogs({ stateDirectory: state })
    logs.sink('api').write('line')
    await logs.finish()
    assert.equal(warnings.length, 1, warnings.join('\n'))
  } finally {
    await chmod(state, 0o700)
  }
})

test('the patterned ready lines still match what the services write', async () => {
  const runner = await readFile(
    join(repository, 'intake-server/src/review/runner/runner-config.ts'),
    'utf8',
  )
  assert.match(runner, /`Bench Intake manual runner ready \(\$\{profile\.kind\}\)\.`/)
  assert.match(runner, /kind: 'owned-disposable'/)
  const main = await readFile(join(repository, 'intake-server/src/main.ts'), 'utf8')
  assert.match(main, /event: 'web_ready',\s+mode: 'restricted_local',\s+web: webAccess\(/)
})

/** A small deterministic generator, so a failing sequence replays from its seed. */
function generator(seed) {
  let state = seed >>> 0
  return (limit) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
    // The high bits: an LCG's low bits repeat with a short period.
    return (state >>> 16) % limit
  }
}

const EVENTS = ['clean', 'clean', 'clean', 'crash', 'live', 'end-live', 'ownerless', 'symlink']

/** One random history of launches against one root, checking retention after every step. */
async function retentionSequence(seed, steps, history) {
  const random = generator(seed)
  const state = await temporary('dev-logs-sequence-')
  const root = join(state, 'dev-logs')
  const elsewhere = await temporary('dev-logs-sequence-target-')
  await writeFile(join(elsewhere, 'keep.txt'), 'kept')
  // A finished record, so following the link would make it look like an old finished run.
  await writeFile(join(elsewhere, 'owner'), FINISHED_OWNER, { mode: 0o600 })
  const keep = 3
  const clock = steppingClock()
  const alive = new Set()
  /** Every run a launcher made: its directory, start order and whether it has finished. */
  const runs = []
  const leftAlone = []
  const live = []
  let nextPid = 10_000
  // A crashed run waits for the next launcher's prune.
  let awaitingPrune = false

  async function launcher() {
    const pid = nextPid++
    alive.add(pid)
    const opened = await savedLogs({
      stateDirectory: state,
      now: clock,
      keep,
      pid,
      isAlive: (candidate) => alive.has(candidate),
    })
    const run = { path: opened.logs.runDirectory, order: runs.length, finished: false, pid }
    runs.push(run)
    return { opened, run }
  }

  for (let step = 0; step < steps; step += 1) {
    const event = EVENTS[random(EVENTS.length)]
    history.push(event)
    if (event === 'clean') {
      const { opened, run } = await launcher()
      await opened.logs.finish()
      run.finished = true
      alive.delete(run.pid)
      awaitingPrune = false
    } else if (event === 'crash') {
      const { run } = await launcher()
      run.finished = true
      alive.delete(run.pid)
      awaitingPrune = true
    } else if (event === 'live' && live.length < 2) {
      live.push(await launcher())
      awaitingPrune = false
    } else if (event === 'end-live' && live.length > 0) {
      const { opened, run } = live.splice(random(live.length), 1)[0]
      await opened.logs.finish()
      run.finished = true
      alive.delete(run.pid)
      awaitingPrune = false
    } else if (event === 'ownerless') {
      await mkdir(root, { recursive: true, mode: 0o700 })
      const path = join(
        root,
        `run-20260101T0000${String(step).padStart(2, '0')}Z-nown${step % 10}x`,
      )
      await mkdir(path, { mode: 0o700 })
      leftAlone.push(path)
    } else if (event === 'symlink') {
      await mkdir(root, { recursive: true, mode: 0o700 })
      const path = join(
        root,
        `run-20260101T0001${String(step).padStart(2, '0')}Z-link${step % 10}x`,
      )
      await symlink(elsewhere, path)
      leftAlone.push(path)
    }

    const present = new Set(await readdir(root).catch(() => []))
    const exists = (path) => present.has(basename(path))
    for (const run of runs.filter((item) => !item.finished)) {
      assert.equal(exists(run.path), true, `live run removed: ${run.path}`)
    }
    for (const path of leftAlone) {
      assert.equal(exists(path), true, `unproven entry removed: ${path}`)
    }
    assert.equal(await readFile(join(elsewhere, 'keep.txt'), 'utf8'), 'kept')
    const finished = runs.filter((item) => item.finished)
    const kept = finished.filter((item) => exists(item.path))
    const removed = finished.filter((item) => !exists(item.path))
    assert.equal(kept.length <= keep + (awaitingPrune ? 1 : 0), true, `kept ${kept.length}`)
    const newestRemoved = Math.max(-1, ...removed.map((item) => item.order))
    const oldestKept = Math.min(Infinity, ...kept.map((item) => item.order))
    assert.equal(newestRemoved < oldestKept, true, 'a newer finished run was removed first')
  }
  for (const { opened } of live) {
    await opened.logs.finish()
  }
}

test('random histories of launches never remove a live or unproven run and keep the newest finished ones', async () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const history = []
    try {
      await retentionSequence(seed, 30, history)
    } catch (error) {
      throw new Error(`seed ${seed}: ${history.join(' ')}`, { cause: error })
    }
  }
})
