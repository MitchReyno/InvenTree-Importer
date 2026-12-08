import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { AgentChild, DEFAULT_LIMITS, type ChildLimits } from '#/agents/child.ts'

/**
 * How `AgentChild` orders the events of one CLI process group today: exit, close, output, error
 * output, refused writes, cancellation, limits, the memory exit's drain and the reap. Each case
 * drives a real process; `agent-child.test.ts` covers the orderings named beside its tests in
 * the change's notes, and these cover the rest.
 */

interface Spawned {
  framing?: 'lines' | 'json'
  limits?: ChildLimits
  /** Out-of-memory kill counts read in turn: at spawn, then at the CLI's exit. */
  counts?: (number | undefined)[]
  signal?: AbortSignal
}

function spawned(script: string, options: Spawned = {}) {
  const counts = options.counts
  return new AgentChild(
    process.execPath,
    ['-e', script],
    tmpdir(),
    { PATH: process.env.PATH },
    options.signal ?? new AbortController().signal,
    options.framing ?? 'lines',
    options.limits ?? DEFAULT_LIMITS,
    counts && (() => counts.shift()),
  )
}

/** Fails a read that takes longer than `ms`, so the test still reaches its cleanup. */
function within<T>(read: Promise<T>, ms = 3000): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('read_timed_out')), ms)
  })
  return Promise.race([read, late]).finally(() => clearTimeout(timer))
}

/** Every frame to the end, or the code the read failed with. */
async function readAll(child: AgentChild) {
  const frames: unknown[] = []
  try {
    for (;;) {
      const frame = await within(child.next())
      if (frame === undefined) {
        return { frames, ended: 'end' }
      }
      frames.push(frame)
    }
  } catch (error) {
    return { frames, ended: (error as Error).message }
  }
}

async function until(condition: () => boolean, what: string) {
  const deadline = Date.now() + 3000
  while (!condition()) {
    assert.ok(Date.now() < deadline, `${what} never happened`)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

/**
 * Spawns a descendant in the CLI's group that holds its output and error output, but not its
 * input, open, running `script`.
 */
const holdingOutput = (script: string) =>
  `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(script)}], { stdio: ['ignore', 'inherit', 'inherit'] });`

const line = (value: unknown) =>
  `process.stdout.write(${JSON.stringify(JSON.stringify(value) + '\n')});`

const SMALL: ChildLimits = { frameBytes: 1024, outputBytes: 4096, queuedBytes: 64 * 1024 }

test('a CLI that exits after its last frame is read to the end', async () => {
  const child = spawned(`${line({ a: 1 })}${line({ b: 2 })}`)
  try {
    assert.deepEqual(await readAll(child), { frames: [{ a: 1 }, { b: 2 }], ended: 'end' })
  } finally {
    await child.close()
  }
})

test('output that arrives after the CLI exited cleanly is still read', async () => {
  const child = spawned(
    `${holdingOutput(`setTimeout(() => { ${line({ late: true })} }, 200)`)} process.exit(0)`,
  )
  try {
    await until(() => child.exited, 'the exit')
    assert.deepEqual(await readAll(child), { frames: [{ late: true }], ended: 'end' })
    assert.equal(child.killedForMemory, false)
  } finally {
    await child.close()
  }
})

test('an unterminated last line is a truncated frame', async () => {
  const child = spawned(`process.stdout.write('{"a":1}')`)
  try {
    assert.deepEqual(await readAll(child), { frames: [], ended: 'agent_truncated_frame' })
  } finally {
    await child.close()
  }
})

test('json framing parses the trailing body at close, and refuses a malformed one', async () => {
  const body = spawned(`process.stdout.write('{"loggedIn":true}')`, { framing: 'json' })
  try {
    assert.deepEqual(await readAll(body), { frames: [{ loggedIn: true }], ended: 'end' })
  } finally {
    await body.close()
  }
  const malformed = spawned(`process.stdout.write('{"loggedIn":')`, { framing: 'json' })
  try {
    assert.deepEqual(await readAll(malformed), { frames: [], ended: 'agent_protocol_invalid' })
  } finally {
    await malformed.close()
  }
})

test('each output limit refuses the turn with its own code', async () => {
  const cases: [string, string][] = [
    // More than the turn's output in all, in lines each within the frame limit.
    [
      `for (let n = 0; n < 10; n++) process.stdout.write(JSON.stringify({ d: 'x'.repeat(600) }) + '\\n')`,
      'agent_output_capacity',
    ],
    // A line over the frame limit, terminated and not.
    [`process.stdout.write('"' + 'x'.repeat(2000) + '"\\n')`, 'agent_frame_capacity'],
    [`process.stdout.write('x'.repeat(2000))`, 'agent_frame_capacity'],
    // A line that is not UTF-8, and one that is not JSON.
    [`process.stdout.write(Buffer.from([0xff, 0x0a]))`, 'agent_protocol_invalid'],
    [`process.stdout.write('not json\\n')`, 'agent_protocol_invalid'],
    // Error output beyond its 128 KiB.
    [
      `process.stderr.write('e'.repeat(129 * 1024)); setInterval(() => {}, 1000)`,
      'agent_output_capacity',
    ],
  ]
  for (const [script, code] of cases) {
    const child = spawned(script, { limits: SMALL })
    try {
      const { ended } = await readAll(child)
      assert.equal(ended, code, script)
    } finally {
      await child.close()
    }
  }
})

test('a CLI that cannot be spawned fails the turn as unavailable', async () => {
  const child = new AgentChild(
    join(tmpdir(), 'bench-no-such-cli'),
    [],
    tmpdir(),
    { PATH: process.env.PATH },
    new AbortController().signal,
  )
  try {
    assert.deepEqual(await readAll(child), { frames: [], ended: 'agent_process_unavailable' })
    await assert.rejects(child.send({ type: 'user' }), /agent_process_unavailable/)
  } finally {
    await child.close()
  }
})

test('a turn cancelled before the CLI starts never spawns it', () => {
  const controller = new AbortController()
  controller.abort()
  assert.throws(() => spawned('', { signal: controller.signal }), { name: 'AbortError' })
})

test('a turn cancelled before any output stays cancelled', async () => {
  const controller = new AbortController()
  const child = spawned(
    `setTimeout(() => { ${line({ late: true })} }, 300); setInterval(() => {}, 1000)`,
    {
      signal: controller.signal,
    },
  )
  try {
    controller.abort()
    assert.deepEqual(await readAll(child), { frames: [], ended: 'agent_cancelled' })
  } finally {
    await child.close()
  }
})

test('a cancelled group that ignores SIGTERM loses its queued output and is killed by the escalation', async () => {
  const controller = new AbortController()
  const child = spawned(
    `process.on('SIGTERM', () => {}); ${line({ ready: true })} ${line({ queued: true })} setInterval(() => {}, 1000)`,
    { signal: controller.signal, counts: [0, 1] },
  )
  try {
    assert.deepEqual(await within(child.next()), { ready: true })
    await new Promise((resolve) => setTimeout(resolve, 50))
    // The frame still queued is discarded with the cancellation.
    controller.abort()
    // No close: the 250 ms escalation after the failure kills the group on its own.
    await until(() => child.exited, 'the escalation kill')
    assert.equal(child.killedForMemory, false)
    await assert.rejects(within(child.next()), /agent_cancelled/)
  } finally {
    await child.close()
  }
})

test('the reap sends SIGKILL every tick until the group is gone', async (t) => {
  const child = spawned(
    `process.on('SIGTERM', () => {}); ${line({ ready: true })} setInterval(() => {}, 1000)`,
    { counts: [0, 1] },
  )
  assert.deepEqual(await within(child.next()), { ready: true })
  // The first three kills do not take, as when the group has not yet gone.
  const kill = process.kill.bind(process)
  let groupKills = 0
  t.mock.method(process, 'kill', (pid: number, signal?: string | number) => {
    if (pid < 0 && signal === 'SIGKILL') {
      groupKills += 1
      if (groupKills <= 3) {
        return true
      }
    }
    return kill(pid, signal)
  })
  try {
    const started = Date.now()
    await child.close()
    assert.ok(groupKills >= 4, `${groupKills} kills`)
    assert.ok(Date.now() - started < 2000)
  } finally {
    t.mock.restoreAll()
  }
  assert.equal(child.killedForMemory, false)
  await assert.rejects(child.next(), /agent_process_failed/)
})

test('a send after the output has closed, and after close, is refused as closed input', async () => {
  const child = spawned(line({ a: 1 }))
  try {
    assert.deepEqual(await readAll(child), { frames: [{ a: 1 }], ended: 'end' })
    await assert.rejects(child.send({ type: 'user' }), /agent_input_closed/)
  } finally {
    await child.close()
  }
  await assert.rejects(child.send({ type: 'user' }), /agent_input_closed/)
})

/** Sends until a write is refused, as a backpressured delivery would. */
async function sendUntilRefused(child: AgentChild) {
  for (;;) {
    await within(child.send({ type: 'user', text: 'x'.repeat(64 * 1024) }))
  }
}

// TODAY'S REFUSED WRITE: task 5 changes the next two cases for the Claude adapter's operator
// messages, which opt in to waiting for the exit; without the option they keep this behaviour.

test('today a write refused by a CLI that exits cleanly after its result discards the result', async () => {
  // The CLI never reads its input, so the writes back up until its exit refuses them.
  const child = spawned(`${line({ type: 'result' })} setTimeout(() => process.exit(0), 200)`)
  try {
    await assert.rejects(sendUntilRefused(child), /agent_input_closed/)
    assert.deepEqual(await readAll(child), { frames: [], ended: 'agent_input_closed' })
  } finally {
    await child.close()
  }
  await assert.rejects(child.next(), /agent_input_closed/)
})

test('today a write refused by a CLI that fails keeps the closed input, not the process failure', async () => {
  const child = spawned(`${line({ ready: true })} setTimeout(() => process.exit(1), 200)`, {
    counts: [0, 0],
  })
  try {
    assert.deepEqual(await within(child.next()), { ready: true })
    await assert.rejects(sendUntilRefused(child), /agent_input_closed/)
  } finally {
    await child.close()
  }
  assert.equal(child.killedForMemory, false)
  await assert.rejects(child.next(), /agent_input_closed/)
})

test('a send once the CLI has exited is refused without failing the turn', async () => {
  // Node destroys the input at the exit, so the write fails in its callback with no stdin
  // error; the output, held open by a descendant, is still read to its end.
  const child = spawned(
    `${holdingOutput(`setTimeout(() => { ${line({ late: true })} }, 300)`)} ${line({ type: 'result' })} process.exit(0)`,
  )
  try {
    await until(() => child.exited, 'the exit')
    await assert.rejects(within(child.send({ type: 'user' })), /agent_input_closed/)
    assert.deepEqual(await readAll(child), {
      frames: [{ type: 'result' }, { late: true }],
      ended: 'end',
    })
  } finally {
    await child.close()
  }
})

/**
 * A CLI killed for memory 50 ms after writing `frames`, whose descendant holds its output open
 * and, once `marker` exists, runs `late`.
 */
function killedForMemory(frames: unknown[], marker: string, late = '') {
  const descendant = `process.on('SIGTERM', () => {}); const wait = setInterval(() => { if (require('node:fs').existsSync(${JSON.stringify(marker)})) { clearInterval(wait); ${late} setInterval(() => {}, 1000) } }, 5)`
  return spawned(
    `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(descendant)}], { stdio: 'inherit' }); ${frames.map(line).join(' ')} setTimeout(() => process.kill(process.pid, 'SIGKILL'), 50)`,
    { counts: [0, 1], limits: SMALL },
  )
}

test('queued frames are read after the drain deadline has passed by the clock, then the memory exit', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'bench-drain-clock-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const child = killedForMemory([{ ready: true }, { last: true }], join(dir, 'never'))
  try {
    await until(() => child.killedForMemory, 'the memory exit')
    // The deadline has passed by the clock, and the 200 ms drain timer has not run.
    const now = performance.now()
    t.mock.method(performance, 'now', () => now + 1000)
    assert.deepEqual(await within(child.next()), { ready: true })
    assert.deepEqual(await within(child.next()), { last: true })
    await assert.rejects(within(child.next(), 100), /agent_memory_exhausted/)
  } finally {
    t.mock.restoreAll()
    await child.close()
  }
})

test('output and error output past the drain deadline are discarded before the timer runs', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'bench-drain-stderr-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const marker = join(dir, 'exit-seen')
  // Malformed output and error output beyond its limit, either of which would fail the turn.
  const child = killedForMemory(
    [{ ready: true }],
    marker,
    `process.stdout.write('not json\\n'); process.stderr.write('e'.repeat(${256 * 1024}));`,
  )
  try {
    await until(() => child.killedForMemory, 'the memory exit')
    const now = performance.now()
    t.mock.method(performance, 'now', () => now + 1000)
    await writeFile(marker, '')
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.deepEqual(await within(child.next()), { ready: true })
    await assert.rejects(within(child.next()), /agent_memory_exhausted/)
  } finally {
    t.mock.restoreAll()
    await child.close()
  }
})

test('close before or after the drain deadline still reads the queued frames, then the memory exit', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'bench-drain-close-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const afterDeadline of [false, true]) {
    const child = killedForMemory([{ ready: true }, { last: true }], join(dir, 'never'))
    try {
      await until(() => child.killedForMemory, 'the memory exit')
      const now = performance.now()
      t.mock.method(performance, 'now', () => (afterDeadline ? now + 1000 : now))
      await child.close()
      assert.deepEqual(await readAll(child), {
        frames: [{ ready: true }, { last: true }],
        ended: 'agent_memory_exhausted',
      })
    } finally {
      t.mock.restoreAll()
      await child.close()
    }
  }
})

test('a drain timer that fires just before its deadline waits again, then ends the waiting read', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'bench-drain-early-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const child = killedForMemory([{ ready: true }], join(dir, 'never'))
  // The clock stands still through the exit, so the deadline is 200 ms past `start`.
  const realNow = performance.now.bind(performance)
  const start = realNow()
  let held: number | undefined = start
  t.mock.method(performance, 'now', () => held ?? realNow())
  try {
    assert.deepEqual(await within(child.next()), { ready: true })
    const pending = child.next()
    pending.catch(() => undefined)
    await until(() => child.killedForMemory, 'the memory exit')
    // A millisecond short of the deadline until the 200 ms timer has fired.
    held = start + 199
    await new Promise((resolve) => setTimeout(resolve, 400))
    held = undefined
    await assert.rejects(within(pending), /agent_memory_exhausted/)
  } finally {
    t.mock.restoreAll()
    await child.close()
  }
})

test('a failure followed by a memory exit keeps the failure', async () => {
  // The kernel kills the CLI as the app stops it for the cancellation.
  const controller = new AbortController()
  const child = spawned(
    `process.on('SIGTERM', () => process.kill(process.pid, 'SIGKILL')); ${line({ ready: true })} ${line({ queued: true })} setInterval(() => {}, 1000)`,
    { signal: controller.signal, counts: [0, 1] },
  )
  try {
    assert.deepEqual(await within(child.next()), { ready: true })
    controller.abort()
    await until(() => child.exited, 'the exit')
    assert.equal(child.killedForMemory, true)
    assert.deepEqual(await readAll(child), { frames: [], ended: 'agent_cancelled' })
    await assert.rejects(child.send({ type: 'user' }), /agent_cancelled/)
  } finally {
    await child.close()
  }
  await assert.rejects(child.next(), /agent_cancelled/)
})
