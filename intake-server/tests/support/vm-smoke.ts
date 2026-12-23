import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { performance } from 'node:perf_hooks'
import { randomBytes } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Pool } from 'pg'
import type { LotSession } from './lot-sessions.ts'

/**
 * The real-VM smoke modes' view of the dedicated qualification VM, through `limactl`, as
 * `tooling/deployment/tests/dispatch/smoke.sh` runs them from the checkout. Each helper reads or
 * writes only under the run's own guest directory, or reads the VM's Docker state.
 */

/** The smoke mode this run selected, or undefined when it is not a smoke run. */
export const smokeMode = process.env.INTAKE_TEST_VM_LIFECYCLE

/**
 * Whether this run is the mode's control, which lifts its limit or bypasses its barrier. A smoke
 * run must say which it is: `smoke.sh` sets the flag for every step, so one inherited from the
 * caller's shell cannot turn a normal step into a control.
 */
export const smokeControl = (() => {
  const flag = process.env.INTAKE_TEST_VM_CONTROL
  if (smokeMode === undefined) {
    return false
  }
  assert.ok(flag === '0' || flag === '1', 'INTAKE_TEST_VM_CONTROL must be 0 or 1 in a smoke run')
  return flag === '1'
})()

/**
 * Reports which assertion a case ran, as its last step: `smoke.sh` requires the line for the run
 * it asked for, so a control can't pass as the normal run or the other way round.
 */
export function assertionPassed(name: string) {
  progress(`assertion ${smokeControl ? 'control' : 'normal'} passed: ${name}`)
}

/** The tests' session limit, which `smoke.sh` also uses for the relay control. */
export const sessionLimit = () => {
  const limit = Number(process.env.INTAKE_TEST_VM_SESSION_LIMIT)
  assert.ok(Number.isInteger(limit) && limit >= 2 && limit <= 8, 'INTAKE_TEST_VM_SESSION_LIMIT')
  return limit
}

/** The lanes the relay was started with. */
export const relayLanes = () => {
  const lanes = Number(process.env.INTAKE_TEST_VM_RELAY_TURNS)
  assert.ok(Number.isInteger(lanes) && lanes >= 1 && lanes <= 8, 'INTAKE_TEST_VM_RELAY_TURNS')
  return lanes
}

function vm() {
  const name = process.env.INTAKE_TEST_VM_NAME
  const guest = process.env.INTAKE_TEST_VM_GUEST
  assert.match(name ?? '', /^[a-z0-9-]+$/, 'INTAKE_TEST_VM_NAME')
  assert.match(guest ?? '', /^\/tmp\/bench-pair-[0-9a-f]{16}$/, 'INTAKE_TEST_VM_GUEST')
  return { name: name!, guest: guest! }
}

/** How long one command in the VM may take unless its caller's deadline is sooner. */
const VM_COMMAND_MS = 30_000

/**
 * Runs a command as root in the VM, with `input` on its standard input, killing it after `ms`.
 */
export function inVm(args: string[], input?: string, ms = VM_COMMAND_MS) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      'limactl',
      ['shell', '--workdir=/', vm().name, 'sudo', ...args],
      {
        encoding: 'utf8',
        timeout: Math.max(1, Math.floor(Math.min(ms, VM_COMMAND_MS))),
        maxBuffer: 4 * 1024 * 1024,
      },
      (error, stdout, stderr) =>
        error ? reject(new Error(`${args[0]}: ${stderr}`)) : resolve(stdout),
    )
    child.stdin?.end(input ?? '')
  })
}

/** A session's files sit under its lot group's lineage, so only a session names them. */
type SessionKey = Pick<LotSession, 'lineage'>

const sessionDirectory = (lineage: string) => {
  assert.match(lineage, /^[0-9a-f-]{36}$/)
  return `${vm().guest}/tool-sessions/${lineage}`
}

/**
 * Writes `name` into the tool worker's session directory for the session's lineage, where the
 * fake CLI runs: `/home/node/sessions/<lineage>` in the worker.
 */
export async function writeSessionFile({ lineage }: SessionKey, name: string, content = '') {
  const directory = sessionDirectory(lineage)
  await inVm([
    'install',
    '-d',
    '-o',
    '1000',
    '-g',
    '1000',
    '-m',
    '0700',
    `${vm().guest}/tool-sessions`,
  ])
  await inVm(['install', '-d', '-o', '1000', '-g', '1000', '-m', '0700', directory])
  await inVm(
    ['install', '-o', '1000', '-g', '1000', '-m', '0644', '/dev/stdin', `${directory}/${name}`],
    content,
  )
}

export async function sessionFileExists({ lineage }: SessionKey, name: string, ms?: number) {
  const out = await inVm(
    ['sh', '-c', 'test -e "$1" && echo yes || true', 'sh', `${sessionDirectory(lineage)}/${name}`],
    undefined,
    ms,
  )
  return out.trim() === 'yes'
}

export async function sessionFile({ lineage }: SessionKey, name: string, ms?: number) {
  return inVm(['cat', `${sessionDirectory(lineage)}/${name}`], undefined, ms).catch(() => '')
}

/** The control requests the fake CLI recorded for `session`, in order. */
export async function controlRequests(session: SessionKey, ms?: number) {
  return (await sessionFile(session, 'controls.jsonl', ms))
    .split('\n')
    .filter(Boolean)
    .map((line) => (JSON.parse(line) as { subtype: string }).subtype)
}

/**
 * The fake CLI's settings for `session`: the `guest-tools` mode unless another is given, so its
 * `system/init` reports the built-ins the sealed manifest passes, with the admission and hold
 * options apart. Another mode reports them too when `toolProfile` is set.
 * Its intake tools are what the session's tool server lists.
 */
export function configureFakeCli(
  session: SessionKey,
  options: {
    admission?: {
      subtype: 'initialize' | 'mcp_status'
      ms?: number
      once?: boolean
      release?: string
    }
    /** Holds the provider start report (`system/init`) until the test creates this file. */
    holdStart?: string
    holdTurn?: string
    /** Prints reasoning and the credentials it can see, those in `printFiles` included. */
    canary?: boolean
    printFiles?: string[]
    mode?: 'ask-steps' | 'crash'
    toolProfile?: true
    /** The lot `ask-steps` asks about, which a stage opening does not name. */
    subjectId?: string
    /** The fields that question affects. */
    fields?: string[]
    /** The file, in the session's directory, the CLI logs its events to. */
    log?: string
  },
) {
  return writeSessionFile(
    session,
    'fake-session.json',
    JSON.stringify({ mode: 'guest-tools', ...options }),
  )
}

/** Sets or removes the greeting hold marker the `controlled-greeting` peer reads. */
export async function setGreetingHold(on: boolean) {
  const marker = `${vm().guest}/guest/hold`
  await (on
    ? inVm(['install', '-o', '1000', '-g', '1000', '-m', '0444', '/dev/null', marker])
    : inVm(['rm', '-f', marker]))
}

/**
 * The VM's clock in nanoseconds, as its Docker engine reads it: the clock `docker events` stamps
 * (the VM's busybox `date` has no sub-second field).
 */
export async function vmNowNs(ms?: number) {
  const text = (await inVm(['docker', 'info', '--format', '{{.SystemTime}}'], undefined, ms)).trim()
  const parts = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?(Z|[+-]\d\d:\d\d)$/.exec(text)
  assert.ok(parts, `the VM's Docker clock: ${text}`)
  const [, seconds, fraction = '', zone] = parts
  const epochMs = Date.parse(`${seconds}${zone}`)
  assert.ok(Number.isFinite(epochMs), `the VM's Docker clock: ${text}`)
  return BigInt(epochMs / 1000) * 1_000_000_000n + BigInt(fraction.padEnd(9, '0'))
}

/** The VM's clock, in seconds, which `docker events --since` takes. */
export async function vmNow(ms?: number) {
  return Number((await vmNowNs(ms)) / 1_000_000_000n)
}

export interface Created {
  name: string
  id: string
}

export interface CreateEvent extends Created {
  /** When the VM's engine created it, in VM nanoseconds. */
  timeNs: bigint
}

/**
 * Guest containers created in the VM from `since` to its clock now (VM seconds), from
 * `docker events`, which reads back to the second.
 */
export async function createdSince(since: number, ms?: number): Promise<CreateEvent[]> {
  const until = await vmNow(ms)
  const out = await inVm(
    [
      'docker',
      'events',
      '--since',
      String(since),
      '--until',
      String(until + 1),
      '--filter',
      'type=container',
      '--filter',
      'event=create',
      '--format',
      '{{.Actor.Attributes.name}} {{.Actor.ID}} {{.TimeNano}}',
    ],
    undefined,
    ms,
  )
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [name, id, time] = line.split(' ')
      return { name, id, timeNs: BigInt(time) }
    })
    .filter((created) => created.name.startsWith('bench-tool-'))
}

/** One lifecycle event of a guest container, from the VM engine's event log. */
export interface LifecycleEvent {
  name: string
  id: string
  action: 'create' | 'start' | 'die' | 'destroy'
  timeNs: bigint
}

/**
 * Guest containers' `create`, `start`, `die` and `destroy` events from `since` (VM seconds) to
 * now: a durable record, so a container that started and exited between two reads still shows.
 */
export async function lifecycleSince(since: number, ms?: number): Promise<LifecycleEvent[]> {
  const until = await vmNow(ms)
  const out = await inVm(
    [
      'docker',
      'events',
      '--since',
      String(since),
      '--until',
      String(until + 1),
      '--filter',
      'type=container',
      ...['create', 'start', 'die', 'destroy'].flatMap((each) => ['--filter', `event=${each}`]),
      '--format',
      '{{.Actor.Attributes.name}} {{.Actor.ID}} {{.Action}} {{.TimeNano}}',
    ],
    undefined,
    ms,
  )
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [name, id, action, time] = line.split(' ')
      return { name, id, action: action as LifecycleEvent['action'], timeNs: BigInt(time) }
    })
    .filter((event) => event.name.startsWith('bench-tool-'))
}

/** Guest containers in the VM now, running or not. */
export async function guestContainers(ms?: number): Promise<Created[]> {
  const out = await inVm(
    [
      'docker',
      'ps',
      '-a',
      '--no-trunc',
      '--filter',
      'name=bench-tool-',
      '--format',
      '{{.Names}} {{.ID}}',
    ],
    undefined,
    ms,
  )
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [name, id] = line.split(' ')
      return { name, id }
    })
}

/** A container's output, its error output included, which `docker logs` writes to its own. */
export async function containerLogs(id: string, ms?: number) {
  return inVm(['sh', '-c', 'docker logs "$1" 2>&1', 'sh', id], undefined, ms).catch(() => '')
}

/** A deadline on the monotonic clock, fixed when it is made: before the action it bounds. */
export interface Deadline {
  readonly ms: number
  remaining(): number
}

export function deadline(ms: number): Deadline {
  const end = performance.now() + ms
  return { ms, remaining: () => end - performance.now() }
}

const TIMED_OUT = Symbol('timed out')

/** `work`'s result if it settles before `by` passes; fails naming `what` otherwise. */
export async function before<T>(work: Promise<T>, by: Deadline, what: string): Promise<T> {
  const left = by.remaining()
  assert.ok(left > 0, `${what} within ${by.ms} ms`)
  const timer = new AbortController()
  try {
    const result = await Promise.race([work, delay(left, TIMED_OUT, { signal: timer.signal })])
    assert.ok(result !== TIMED_OUT && by.remaining() >= 0, `${what} within ${by.ms} ms`)
    return result as T
  } finally {
    timer.abort()
  }
}

/**
 * Waits for `check` to hold before `bound` passes, failing with `what` otherwise. Each probe is
 * given only the time left and abandoned when it runs out, and a result that arrives after the
 * cutoff is refused, so a slow probe can't credit the case with a state reached too late.
 */
export async function within(
  check: (ms: number) => Promise<boolean> | boolean,
  what: string,
  bound: Deadline | number,
) {
  const by = typeof bound === 'number' ? deadline(bound) : bound
  for (;;) {
    const left = by.remaining()
    assert.ok(left > 0, `${what} within ${by.ms} ms`)
    if (
      await before(
        Promise.resolve().then(() => check(left)),
        by,
        what,
      )
    ) {
      return
    }
    await delay(Math.max(0, Math.min(250, by.remaining())))
  }
}

/** The containers the turn keeper creates for one tool launch: the worker, its peer and its egress. */
export function guestNames(runId: string) {
  return [`bench-tool-${runId}`, `bench-tool-${runId}-peer`, `bench-tool-${runId}-egress`]
}

/**
 * Waits for the containers of the given launches to be removed. Other guests in the VM, such as
 * a personal relay's, are not this run's and are left out.
 */
export function noGuestLeft(runIds: string[]) {
  const names = new Set(runIds.flatMap(guestNames))
  return within(
    async (ms) => !(await guestContainers(ms)).some((each) => names.has(each.name)),
    "no guest container of this run's launches left",
    60_000,
  )
}

/** A progress line for the smoke watchdog, which ends a step that prints nothing for too long. */
export function progress(text: string) {
  process.stderr.write(`smoke: ${text}\n`)
}

export interface SessionState {
  session_state: string
  turn_count: string
  native_session_id: string | null
  startup_timeouts: number
}

export async function sessionState(pool: Pool, attemptId: string) {
  const rows = await pool.query<SessionState>(
    'SELECT session_state,turn_count::text,native_session_id,startup_timeouts FROM agent_session WHERE attempt_id=$1',
    [attemptId],
  )
  return rows.rows[0]
}

/**
 * The attempt's held slot, if any. Its `turn_child` is `none` from the claim until the turn
 * records its command, then `vm` (`slots.ts`, migration 0040).
 */
export async function heldSlot(pool: Pool, attemptId: string) {
  const rows = await pool.query<{ turn_child: string | null }>(
    'SELECT turn_child FROM agent_slot WHERE attempt_id=$1',
    [attemptId],
  )
  return rows.rows[0]
}

export async function failureCodes(pool: Pool, attemptId: string) {
  const rows = await pool.query<{ code: string; causes: unknown }>(
    "SELECT diagnostic->>'code' AS code, diagnostic->'causes' AS causes FROM agent_session_failure WHERE attempt_id=$1",
    [attemptId],
  )
  return rows.rows
}

/**
 * Publish a fresh fixture default as seed-versions.sh does. The running turn keeps
 * its original directory mounted while later turns resolve the new version.
 */
export async function saveClaudeToken(token: string) {
  await inVm(
    [
      'sh',
      '-ec',
      `umask 077
      cd "$1"
      mkdir "$2"
      cat > "$2/secret"
      chown -R 1000:1000 "$2"
      printf '{"default":"%s"}' "$2" > store.json.next
      mv store.json.next store.json`,
      'sh',
      `${vm().guest}/claude-versions/token`,
      randomBytes(16).toString('hex'),
    ],
    token,
  )
}
