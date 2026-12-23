import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import test from 'node:test'
import {
  failureDetail,
  startFailure,
  stopChild,
  whenClosed,
} from '../deployment/bridge/relay-child.mjs'

const WARNINGS =
  'mux_client_request_session: session request failed: Session open refused by peer\r\n' +
  'ControlSocket /home/me/ssh.sock already exists, disabling multiplexing\r\n'
/** Keeps a script running without its input holding it open. */
const STAY = 'setInterval(() => {}, 1000);'

/** Runs `script` in Node as a peer; it and what it started are killed when the case ends. */
function peer(t, script, env = {}) {
  const child = spawn(process.execPath, ['-e', script], {
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, ...env },
  })
  const closed = whenClosed(child)
  t.after(() => {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch (error) {
      assert.equal(error.code, 'ESRCH')
    }
  })
  return { child, closed }
}

/** A script that writes each part to its error output, 100 ms apart, then runs `after`. */
function says(parts, after = STAY) {
  return `
    const parts = ${JSON.stringify(parts)}
    const next = () => {
      if (parts.length === 0) { ${after}; return }
      process.stderr.write(parts.shift())
      setTimeout(next, 100)
    }
    next()`
}

for (const [name, parts] of Object.entries({
  'ready alone': ['ready\n'],
  'a warning, then ready': [WARNINGS, 'ready\n'],
  'a warning and ready in one chunk': [WARNINGS + 'ready\n'],
  'a warning after ready in the same chunk': ['ready\n' + WARNINGS],
  'ready split across chunks': [WARNINGS + 're', 'ady', '\n'],
  'ready ending in a carriage return': ['ready\r\n'],
})) {
  test(`a peer is ready after ${name}`, async (t) => {
    const { child, closed } = peer(t, says(parts))
    assert.equal(await startFailure(child, closed, { timeoutMs: 10_000 }), undefined)
  })
}

test('output after ready is drained, so it never blocks the peer', async (t) => {
  // More than a pipe holds, and the peer reports on its output once all of it is written.
  const flood = "process.stderr.write('w'.repeat(1 << 20), () => process.stdout.write('done'))"
  const { child, closed } = peer(t, says(['ready\n'], flood))
  assert.equal(await startFailure(child, closed, { timeoutMs: 10_000 }), undefined)
  const [data] = await once(child.stdout, 'data')
  assert.equal(String(data), 'done')
})

test('a peer that exits before ready fails with its last words', async (t) => {
  const said = ['not ready\n', 'Error: No such container\n']
  const { child, closed } = peer(t, says(said, 'process.exit(3)'))
  assert.deepEqual(await startFailure(child, closed, { timeoutMs: 10_000 }), {
    reason: 'exited',
    exit: 3,
    detail: 'not ready Error: No such container',
  })
})

test('a peer that never says ready on a line of its own times out', async (t) => {
  const { child, closed } = peer(
    t,
    says([
      'already\n',
      ' ready\n',
      'ready to go\n',
      'x' + ' '.repeat(5000),
      'ready\n',
      'half a li',
    ]),
  )
  const failure = await startFailure(child, closed, { timeoutMs: 1500 })
  assert.equal(failure.reason, 'timeout')
  assert.equal(failure.exit, undefined)
  assert.equal(failure.detail, 'already ready ready to go')
})

test('a peer that cannot be started, or is given up on, says so', async (t) => {
  const child = spawn('/nonexistent/limactl', [], { stdio: ['pipe', 'pipe', 'pipe'] })
  const missing = await startFailure(child, whenClosed(child), { timeoutMs: 10_000 })
  assert.equal(missing.reason, 'exited')
  assert.equal(missing.detail, 'ENOENT')

  const silent = peer(t, STAY)
  const stop = new AbortController()
  const waiting = startFailure(silent.child, silent.closed, {
    timeoutMs: 60_000,
    signal: stop.signal,
  })
  stop.abort()
  assert.equal((await waiting).reason, 'stopped')
})

test('a failure detail is one short line with no credential in it', () => {
  const env = {
    SOME_API_KEY: 'hunter2-hunter2',
    LONG_TOKEN: 'hunter2-hunter2-more',
    LANG: 'en_AU.UTF-8',
  }
  const detail = failureDetail(
    `en_AU.UTF-8\u001b\u0007\nbad hunter2-hunter2-more\r\nhttp://me:pw@host/ ${'a1'.repeat(20)}\n`,
    env,
  )
  assert.equal(detail, 'en_AU.UTF-8 bad [redacted] http://[redacted]@host/ [redacted]')
  assert.equal(failureDetail('word '.repeat(500), {}).length, 300)
  const twoLines = { DEPLOY_KEY: 'first half\nsecond half' }
  assert.equal(failureDetail('bad first half\n', twoLines), 'bad [redacted]')
})

test('output past the limit is dropped by whole lines, so no part of a credential is left', async (t) => {
  process.env.FAKE_RELAY_API_KEY = 'alpha bravo123'
  t.after(() => delete process.env.FAKE_RELAY_API_KEY)
  const long = 'alpha bravo123' + ' '.repeat(4090)
  const said = [
    'alpha bravo123\n' + ' '.repeat(4090) + '\n',
    long,
    ' x\n',
    'alpha bra',
    'vo123 gone\n',
    long,
  ]
  const { child, closed } = peer(t, says(said, 'process.exit(1)'))
  assert.equal((await startFailure(child, closed, { timeoutMs: 10_000 })).detail, '[redacted] gone')
})

// A process that holds its parent's output open for a while after the parent has gone.
const ORPHAN = `require('node:child_process').spawn('sleep', ['30'], { stdio: 'inherit' });`

for (const [name, script] of Object.entries({
  'ignores its signal': `process.on('SIGTERM', () => {}); ${STAY}`,
  'leaves a process holding its output': `${ORPHAN} ${STAY}`,
  'left output nobody read': `process.stdout.write('x'.repeat(1000)); ${STAY}`,
})) {
  test(`stopping a peer that ${name} finishes`, async (t) => {
    const { child, closed } = peer(t, `${script} process.stderr.write('ready\\n')`)
    assert.equal(await startFailure(child, closed, { timeoutMs: 10_000 }), undefined)
    const stopped = stopChild(child, closed).then(() => 'stopped')
    const late = new Promise((resolve) => setTimeout(resolve, 8000, 'still waiting').unref())
    assert.equal(await Promise.race([stopped, late]), 'stopped')
    assert.ok(child.exitCode !== null || child.signalCode !== null)
  })
}
