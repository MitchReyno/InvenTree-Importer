import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { performance } from 'node:perf_hooks'
import { AgentChild } from '#/agents/child.ts'
import type { ChildOutputTap } from '#/agents/raw-output.ts'
import { AgentChild as ParentAgentChild } from './support/parent-agent-child.ts'

/**
 * The lifecycle machine against the parent's `AgentChild`, kept verbatim in
 * `support/parent-agent-child.ts`. Both run the same seeded script on a scripted process, clock and
 * timers, and their traces must be identical: every tap call with its arguments and clock, every
 * signal, timer armed, fired and cleared, write, out-of-memory sample, and what each read, send and
 * close returned. Script steps land between any two of the child's own awaits (a read waiting, a
 * write before its callback, a reap tick), a tap can take time, and a line tap can read again from
 * inside itself.
 */

// The seed search: how many scripts, from which seed, and whether a line tap may read from inside
// itself (off to look past a re-entrancy difference for the next one).
const SEEDS = Number(process.env.CHILD_DIFFERENTIAL_SEEDS ?? 1500)

/** What the scripts reach, reported as a diagnostic: how many parent traces show each. */
const COVERAGE: [string, RegExp][] = [
  ['line accepted', /tap line /],
  ['read from inside a tap', /inner read \d+ ->/],
  ['line refused over the frame limit', /refused \d+ frame limit/],
  ['line refused over the queue limit', /refused \d+ queue limit/],
  ['output limit', /refused \d+ output limit/],
  ['invalid line', /invalid line/],
  ['partial line', /partial line/],
  ['unterminated line', /unterminated/],
  ['stderr refused', /stderr \d+ false/],
  ['output discarded', /discarded/],
  ['memory exit', /memory=true/],
  ['memory exhausted read', /agent_memory_exhausted/],
  ['escalation kill', /arm 250[\s\S]*fire[\s\S]*kill SIGKILL/],
  ['reap kill', /delay 20[\s\S]*kill SIGKILL/],
  ['reap pending', /close \d+ !! research_reap_unconfirmed/],
  ['refused write', /send \d+ !! agent_input_closed/],
  ['cancelled', /agent_cancelled/],
]
const REENTER = process.env.CHILD_DIFFERENTIAL_REENTER !== '0'

const LIMITS = { frameBytes: 16, outputBytes: 96, queuedBytes: 32 }
const PID = 4242

type Child = Pick<AgentChild, 'send' | 'endInput' | 'next' | 'close' | 'exited' | 'killedForMemory'>
type Construct = new (...args: ConstructorParameters<typeof AgentChild>) => Child

function seeded(seed: number) {
  let value = seed >>> 0
  const next = () => {
    value = (value + 0x6d2b79f5) >>> 0
    let mixed = value
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
  return {
    below: (n: number) => Math.floor(next() * n),
    pick: <T>(items: readonly T[]) => items[Math.floor(next() * items.length)],
  }
}

const bytes = (text: string) => [...Buffer.from(text)]

/** Stdout chunks for `lines`: whole, partial, empty, oversized, invalid UTF-8 and over the queue. */
const LINE_CHUNKS: number[][] = [
  bytes('{"a":1}\n'),
  bytes('{"a":1}\n{"b":2}\n'),
  bytes('{"a":1}\n{"b":2}\nnope\n{"c":3}\n'),
  bytes('{"c":'),
  bytes('3}\n'),
  bytes('\n\n'),
  bytes(`${'x'.repeat(20)}\n{"d":4}\n`),
  [0x22, 0xff, 0x22, 0x0a],
  [...Array(20).fill(0xff), 0x0a],
  bytes('y'.repeat(20)),
  bytes('{"e":"é"}\n'),
  bytes('[1,2,3,4,5,6,7]\n[1,2,3,4,5,6,7]\n[1,2,3]\n'),
  bytes('z'.repeat(70)),
]

const JSON_CHUNKS: number[][] = [
  bytes('{"ok":'),
  bytes('true}'),
  [0x22, 0xc3, 0xa9, 0x22],
  [0x22, 0xff, 0x22],
  bytes('z'.repeat(70)),
]

type Step =
  | { kind: 'spawn' }
  | { kind: 'spawnError' }
  | { kind: 'stdout'; chunk: number[] }
  | { kind: 'stderr'; size: number }
  | { kind: 'writeDone' }
  | { kind: 'inputRefused' }
  | { kind: 'exit'; code: number | null; signal: NodeJS.Signals | null; oomKills: number }
  | { kind: 'close' }
  | { kind: 'groupGone' }
  | { kind: 'abort' }
  | { kind: 'next' }
  | { kind: 'send' }
  | { kind: 'endInput' }
  | { kind: 'closeChild' }
  | { kind: 'advance'; ms: number }

interface Script {
  framing: 'lines' | 'json'
  providerIsChild: boolean
  counted: boolean
  steps: Step[]
  /** For the n-th tap call: how long it takes, and whether a line tap reads from inside itself. */
  tapCost: number[]
  reenter: boolean[]
}

/**
 * A script a real process could follow: the spawn or its error first; output, input errors and
 * the exit only after the spawn; the exit once, with a code or a signal; the close once, after the
 * exit or the spawn error; the group gone only after the close. The app's calls and the clock can
 * come at any point.
 */
function script(seed: number): Script {
  const random = seeded(seed)
  const framing = random.pick(['lines', 'json'] as const)
  const steps: Step[] = []
  let spawned = false
  let failedSpawn = false
  let exited = false
  let closed = false
  let gone = false
  for (let n = 0; n < 30; n += 1) {
    const choices: (() => Step)[] = [
      () => ({ kind: 'next' }),
      () => ({ kind: 'next' }),
      () => ({ kind: 'advance', ms: random.pick([1, 20, 199, 200, 201, 249, 250, 300, 2100]) }),
      () => ({ kind: 'send' }),
      () => ({ kind: 'endInput' }),
    ]
    // Cancellation and close end most scripts early, so they come less often.
    if (random.below(4) === 0) {
      choices.push(
        () => ({ kind: 'abort' }),
        () => ({ kind: 'closeChild' }),
      )
    }
    if (!spawned && !failedSpawn) {
      choices.push(
        () => ({ kind: 'spawn' }),
        () => ({ kind: 'spawn' }),
        () => ({ kind: 'spawnError' }),
      )
    }
    if (spawned && !closed) {
      const chunks = framing === 'lines' ? LINE_CHUNKS : JSON_CHUNKS
      choices.push(
        () => ({ kind: 'stdout', chunk: random.pick(chunks) }),
        () => ({ kind: 'stdout', chunk: random.pick(chunks) }),
        () => ({ kind: 'stdout', chunk: random.pick(chunks) }),
        () => ({ kind: 'stderr', size: random.pick([10, 10, 10, 70 * 1024]) }),
        () => ({ kind: 'writeDone' }),
        () => ({ kind: 'inputRefused' }),
      )
      if (!exited) {
        choices.push(() => {
          const signal = random.pick([null, null, 'SIGKILL', 'SIGKILL', 'SIGTERM'] as const)
          return {
            kind: 'exit',
            code: signal ? null : random.pick([0, 1]),
            signal,
            oomKills: random.pick([0, 1]),
          }
        })
      }
    }
    if ((exited || failedSpawn) && !closed) {
      choices.push(() => ({ kind: 'close' }))
    }
    if (closed && !gone) {
      choices.push(() => ({ kind: 'groupGone' }))
    }
    const step = random.pick(choices)()
    spawned ||= step.kind === 'spawn'
    failedSpawn ||= step.kind === 'spawnError'
    exited ||= step.kind === 'exit'
    closed ||= step.kind === 'close'
    gone ||= step.kind === 'groupGone'
    steps.push(step)
  }
  return {
    framing,
    providerIsChild: random.below(2) === 0,
    counted: random.below(4) !== 0,
    steps,
    tapCost: Array.from({ length: 200 }, () => random.pick([0, 0, 0, 1, 2])),
    reenter: Array.from({ length: 200 }, () => REENTER && random.below(3) === 0),
  }
}

interface Timer {
  id: number
  at: number
  fn: () => void
  cleared: boolean
}

/** The scripted process, clock and timers both children see, and the trace they write. */
class World {
  now = 1000
  trace: string[] = []
  timers: Timer[] = []
  nextTimer = 1
  groupAlive = true
  proc: (EventEmitter & Record<string, unknown>) | undefined
  writes: ((error?: Error | null) => void)[] = []
  taps = 0

  log(entry: string) {
    this.trace.push(`${this.now - 1000}: ${entry}`)
  }

  setTimeout(fn: () => void, ms: number) {
    const timer: Timer = { id: this.nextTimer++, at: this.now + ms, fn, cleared: false }
    this.timers.push(timer)
    this.log(`arm ${ms}`)
    return Object.assign(timer, { unref: () => timer, ref: () => timer })
  }

  clearTimeout(handle: unknown) {
    const timer = this.timers.find((candidate) => candidate === handle)
    if (timer && !timer.cleared) {
      timer.cleared = true
      this.log(`clear ${timer.at - this.now}`)
    }
  }

  delay(ms: number) {
    return new Promise<void>((resolve) => {
      const timer: Timer = { id: this.nextTimer++, at: this.now + ms, fn: resolve, cleared: false }
      this.timers.push(timer)
      this.log(`delay ${ms}`)
    })
  }

  kill(pid: number, signal: NodeJS.Signals | 0) {
    if (pid !== -PID) {
      throw new Error(`unexpected kill of ${pid}`)
    }
    if (signal === 0) {
      if (!this.groupAlive) {
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
      }
      return true
    }
    this.log(`kill ${signal}`)
    if (!this.groupAlive) {
      throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
    }
    return true
  }

  spawn() {
    const proc = new EventEmitter() as EventEmitter & Record<string, unknown>
    const stdin = new EventEmitter() as EventEmitter & Record<string, unknown>
    stdin.write = (chunk: string, callback: (error?: Error | null) => void) => {
      this.log(`write ${chunk.length}`)
      this.writes.push(callback)
      return true
    }
    stdin.end = () => this.log('end input')
    Object.assign(proc, {
      pid: PID,
      stdin,
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
    })
    this.proc = proc
    return proc
  }

  tap(): ChildOutputTap {
    const report = (entry: string) => {
      this.log(`tap ${entry}`)
      this.now += this.tapCost[this.taps] ?? 0
      this.taps += 1
    }
    return {
      providerStarted: () => report('started'),
      stdoutChunk: (count) => report(`stdout ${count}`),
      stdoutLine: (line, frame) => {
        const index = this.taps
        report(`line ${line.length} ${JSON.stringify(frame)}`)
        if (this.reenter[index] && this.child) {
          this.read('inner')
        }
      },
      stdoutInvalidLine: (count) => report(`invalid line ${count}`),
      stdoutRefused: (count, reason) => report(`refused ${count} ${reason}`),
      stdoutPartialLine: (count) => report(`partial line ${count}`),
      stdoutDiscarded: (count) => report(`discarded ${count}`),
      stdoutUnterminated: (count) => report(`unterminated ${count}`),
      stderrChunk: (chunk, accepted) => report(`stderr ${chunk.length} ${accepted}`),
      endedEarly: () => report('ended early'),
    }
  }

  tapCost: number[] = []
  reenter: boolean[] = []
  child: Child | undefined
  reads = 0

  /** Starts a read and records what it returns when it settles. */
  read(label: string) {
    const id = `${label} read ${(this.reads += 1)}`
    this.child!.next().then(
      (value) => this.log(`${id} -> ${JSON.stringify(value)}`),
      (error: Error) => this.log(`${id} !! ${error.message}`),
    )
  }

  /** Runs every timer due by `until`, in order, letting each one's continuations run. */
  async advance(until: number) {
    for (;;) {
      const due = this.timers
        .filter((timer) => !timer.cleared && timer.at <= until)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0]
      if (!due) {
        break
      }
      due.cleared = true
      this.now = Math.max(this.now, due.at)
      this.log('fire')
      due.fn()
      await settle()
    }
    this.now = Math.max(this.now, until)
  }
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

/** Installs the world's spawn, clock, timers and signals for one run, and removes them after. */
function install(t: TestContext, world: World) {
  const require = createRequire(import.meta.url)
  const childProcess = require('node:child_process') as { spawn: () => unknown }
  const timersPromises = require('node:timers/promises') as { setTimeout: (ms: number) => unknown }
  t.mock.method(childProcess, 'spawn', () => world.spawn())
  t.mock.method(timersPromises, 'setTimeout', (ms: number) => world.delay(ms))
  syncBuiltinESMExports()
  t.mock.method(globalThis, 'setTimeout', (fn: () => void, ms: number) => world.setTimeout(fn, ms))
  t.mock.method(globalThis, 'clearTimeout', (handle: unknown) => world.clearTimeout(handle))
  t.mock.method(performance, 'now', () => world.now)
  t.mock.method(Date, 'now', () => 1_700_000_000_000 + world.now)
  t.mock.method(process, 'kill', (pid: number, signal: NodeJS.Signals | 0) =>
    world.kill(pid, signal),
  )
  return () => {
    t.mock.reset()
    syncBuiltinESMExports()
  }
}

/** Runs `plan` against one implementation and returns its trace. */
async function traced(t: TestContext, Implementation: Construct, plan: Script) {
  const world = new World()
  world.tapCost = plan.tapCost
  world.reenter = plan.reenter
  const restore = install(t, world)
  const controller = new AbortController()
  let sends = 0
  let closes = 0
  const counts = plan.counted ? [0, 1] : undefined
  try {
    const child = new Implementation(
      '/bin/cli',
      [],
      '/',
      {},
      controller.signal,
      plan.framing,
      LIMITS,
      counts &&
        (() => {
          world.log('oom sample')
          return counts.shift()
        }),
      { tap: world.tap(), providerIsChild: plan.providerIsChild },
    )
    world.child = child
    const proc = world.proc!
    for (const step of plan.steps) {
      world.log(`> ${JSON.stringify(step)}`)
      switch (step.kind) {
        case 'spawn':
          proc.emit('spawn')
          break
        case 'spawnError':
          proc.emit('error', new Error('ENOENT'))
          break
        case 'stdout':
          ;(proc.stdout as EventEmitter).emit('data', Buffer.from(step.chunk))
          break
        case 'stderr':
          ;(proc.stderr as EventEmitter).emit('data', Buffer.alloc(step.size))
          break
        case 'writeDone':
          world.writes.shift()?.(null)
          break
        case 'inputRefused': {
          const error = Object.assign(new Error('EPIPE'), { code: 'EPIPE' })
          world.writes.shift()?.(error)
          ;(proc.stdin as EventEmitter).emit('error', error)
          break
        }
        case 'exit':
          if (counts) {
            counts[0] = step.oomKills
          }
          proc.emit('exit', step.code, step.signal)
          break
        case 'close': {
          const exit = plan.steps.find((candidate) => candidate.kind === 'exit')
          proc.emit('close', exit?.kind === 'exit' ? exit.code : -2)
          break
        }
        case 'groupGone':
          world.groupAlive = false
          break
        case 'abort':
          controller.abort()
          break
        case 'next':
          world.read('app')
          break
        case 'send': {
          const id = (sends += 1)
          child.send({ type: 'user', n: id }).then(
            () => world.log(`send ${id} ok`),
            (error: Error) => world.log(`send ${id} !! ${error.message}`),
          )
          break
        }
        case 'endInput':
          child.endInput()
          break
        case 'closeChild': {
          const id = (closes += 1)
          child.close().then(
            () => world.log(`close ${id} ok`),
            (error: Error) => world.log(`close ${id} !! ${error.message}`),
          )
          break
        }
        case 'advance':
          await world.advance(world.now + step.ms)
          break
      }
      await settle()
      world.log(`exited=${child.exited} memory=${child.killedForMemory}`)
    }
    // Let every timer and reap the script started run out.
    await world.advance(world.now + 5000)
    await settle()
  } finally {
    restore()
  }
  return world.trace
}

/** The first line where two traces part, with the lines before it for context. */
function firstDifference(parent: string[], machine: string[]) {
  const length = Math.max(parent.length, machine.length)
  for (let n = 0; n < length; n += 1) {
    if (parent[n] !== machine[n]) {
      return [
        ...parent.slice(Math.max(0, n - 12), n).map((line) => `  ${line}`),
        `- parent:  ${parent[n] ?? '(end)'}`,
        `+ machine: ${machine[n] ?? '(end)'}`,
      ].join('\n')
    }
  }
  return undefined
}

test('the lifecycle machine traces exactly as the parent child does, on seeded scripts', async (t) => {
  const mismatches: string[] = []
  const reached = new Map(COVERAGE.map(([name]) => [name, 0]))
  const first = Number(process.env.CHILD_DIFFERENTIAL_FIRST_SEED ?? 1)
  for (let seed = first; seed < first + SEEDS; seed += 1) {
    const plan = script(seed)
    const parent = await traced(t, ParentAgentChild as unknown as Construct, plan)
    const machine = await traced(t, AgentChild, plan)
    const whole = parent.join('\n')
    for (const [name, pattern] of COVERAGE) {
      if (pattern.test(whole)) {
        reached.set(name, reached.get(name)! + 1)
      }
    }
    const difference = firstDifference(parent, machine)
    if (difference) {
      mismatches.push(`seed ${seed} (${plan.framing})\n${difference}`)
      if (mismatches.length >= 3) {
        break
      }
    }
  }
  t.diagnostic(`scripts reaching each case: ${JSON.stringify(Object.fromEntries(reached))}`)
  assert.deepEqual(mismatches, [], mismatches.join('\n\n'))
})
