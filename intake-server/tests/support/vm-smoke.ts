import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import type { Pool } from 'pg'

/**
 * The real-VM smoke modes' view of the dedicated qualification VM, through `limactl`, as
 * `tooling/deployment/tests/dispatch/smoke.sh` runs them from the checkout. Each helper reads or
 * writes only under the run's own guest directory, or reads the VM's Docker state.
 */

/** The smoke mode this run selected, or undefined when it is not a smoke run. */
export const smokeMode = process.env.INTAKE_TEST_VM_LIFECYCLE

/** Whether this run is the mode's control, which lifts its limit or bypasses its barrier. */
export const smokeControl = process.env.INTAKE_TEST_VM_CONTROL === '1'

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

/** Runs a command as root in the VM, with `input` on its standard input. */
export function inVm(args: string[], input?: string) {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      'limactl',
      ['shell', '--workdir=/', vm().name, 'sudo', ...args],
      { encoding: 'utf8', timeout: 30_000, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) =>
        error ? reject(new Error(`${args[0]}: ${stderr}`)) : resolve(stdout),
    )
    child.stdin?.end(input ?? '')
  })
}

const sessionDirectory = (lineage: string) => {
  assert.match(lineage, /^[0-9a-f-]{36}$/)
  return `${vm().guest}/tool-sessions/${lineage}`
}

/**
 * Writes `name` into the tool worker's session directory for `lineage` (a lot session's job),
 * where the fake CLI runs: `/home/node/sessions/<lineage>` in the worker.
 */
export async function writeSessionFile(lineage: string, name: string, content = '') {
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

export async function sessionFileExists(lineage: string, name: string) {
  return (
    (
      await inVm([
        'sh',
        '-c',
        'test -e "$1" && echo yes || true',
        'sh',
        `${sessionDirectory(lineage)}/${name}`,
      ])
    ).trim() === 'yes'
  )
}

export async function sessionFile(lineage: string, name: string) {
  return inVm(['cat', `${sessionDirectory(lineage)}/${name}`]).catch(() => '')
}

/** The control requests the fake CLI recorded for `lineage`, in order. */
export async function controlRequests(lineage: string) {
  return (await sessionFile(lineage, 'controls.jsonl'))
    .split('\n')
    .filter(Boolean)
    .map((line) => (JSON.parse(line) as { subtype: string }).subtype)
}

/**
 * The fake CLI's settings for `lineage`: always the `guest-tools` mode, so its `system/init`
 * reports the built-ins the sealed manifest passes, with the admission and hold options apart.
 */
export function configureFakeCli(
  lineage: string,
  options: {
    admission?: {
      subtype: 'initialize' | 'mcp_status'
      ms?: number
      once?: boolean
      release?: string
    }
    holdTurn?: string
  },
) {
  return writeSessionFile(
    lineage,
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

/** The VM's clock, in seconds, which `docker events` reads. */
export async function vmNow() {
  return Number((await inVm(['date', '+%s'])).trim())
}

export interface Created {
  name: string
  id: string
}

/** Guest containers created in the VM from `since` to `until` (VM seconds), from `docker events`. */
export async function createdBetween(since: number, until: number): Promise<Created[]> {
  const out = await inVm([
    'docker',
    'events',
    '--since',
    String(since),
    '--until',
    String(until),
    '--filter',
    'type=container',
    '--filter',
    'event=create',
    '--format',
    '{{.Actor.Attributes.name}} {{.Actor.ID}}',
  ])
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [name, id] = line.split(' ')
      return { name, id }
    })
    .filter((created) => created.name.startsWith('bench-tool-'))
}

/** Guest containers in the VM now, running or not. */
export async function guestContainers(): Promise<Created[]> {
  const out = await inVm([
    'docker',
    'ps',
    '-a',
    '--no-trunc',
    '--filter',
    'name=bench-tool-',
    '--format',
    '{{.Names}} {{.ID}}',
  ])
  return out
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [name, id] = line.split(' ')
      return { name, id }
    })
}

/** A container's output, its error output included, which `docker logs` writes to its own. */
export async function containerLogs(id: string) {
  return inVm(['sh', '-c', 'docker logs "$1" 2>&1', 'sh', id]).catch(() => '')
}

/** Waits for `check` to hold, failing with `what` after `ms`. */
export async function within(check: () => Promise<boolean> | boolean, what: string, ms: number) {
  const deadline = Date.now() + ms
  while (!(await check())) {
    assert.ok(Date.now() < deadline, `${what} within ${ms} ms`)
    await delay(250)
  }
}

/** Waits for every guest container in the VM to be removed. */
export function noGuestLeft() {
  return within(
    async () => (await guestContainers()).length === 0,
    'no guest container left',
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
