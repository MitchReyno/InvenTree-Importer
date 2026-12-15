import { discardLog } from '#/events/log.ts'
import { systemClock } from '#/time/clock.ts'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { freePort } from '@invimport/test-kit/io'
import { ownedResources, ownedTask } from '@invimport/test-kit/owned'
import { processingFixture } from './processing.ts'
import { pairedCertificates } from './vm-pairing.ts'
import { laneGuest } from './vm-lanes.ts'
import { lotSession } from './sessions.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import { runSessionTurn } from '#/agents/session/session-runner.service.ts'
import { startRawOutputWriter } from '#/agents/raw-output-storage.service.ts'
import { startSessionBridge } from '#/agents/shared-vm/coordinator.ts'
import { serveGuestTurn } from '#/agents/shared-vm/guest-turn.ts'
import { nativeTurn } from '#/agents/shared-vm/native-turn.ts'
import type { syntheticTurn } from '#/agents/session/synthetic-turn.ts'

/**
 * One API-key turn from the real coordinator to the real guest turn handler. The guest runs the
 * fake Claude CLI through the shared driver unless `runNative` replaces it. The turn's effort is
 * Max; `events` is what the fake CLI logged, including its opening.
 */
export async function guestTurn(
  t: TestHooks,
  {
    runNative,
    runSynthetic,
    stageInstructions,
    mode = 'normal',
    rawOutput = false,
  }: {
    runNative?: typeof nativeTurn
    /** Given, the turn is a `synthetic-session/1` turn and this runs it in the guest. */
    runSynthetic?: typeof syntheticTurn
    /** The step instructions the input seals, if any. */
    stageInstructions?: string
    /** The fake CLI's mode. */
    mode?: string
    /** Stores the turn's raw output record, as the worker does with retention on. */
    rawOutput?: boolean
  } = {},
) {
  const own = ownedResources(t)
  const root = await mkdtemp(join(tmpdir(), 'bench-vm-effort-'))
  own(() => rm(root, { recursive: true, force: true }))
  await pairedCertificates(root)
  const executable = join(root, 'provider.cjs')
  const source = await readFile(new URL('../fixtures/session-agent.cjs', import.meta.url), 'utf8')
  await writeFile(executable, '#!/usr/bin/env node\n' + source)
  await chmod(executable, 0o755)
  // A temporary directory stands in for the keeper's version bind in nativeTurn.
  const keyMount = join(root, 'run/api-key')
  await mkdir(keyMount, { recursive: true })
  await mkdir(join(root, 'home/node/.claude'), { recursive: true })
  await writeFile(join(keyMount, 'secret'), 'test-key', { mode: 0o600 })
  const before = { ...process.env }
  process.env.INTAKE_CLAUDE_EXECUTABLE = executable
  process.env.INTAKE_VM_API_KEY_PROVIDER = 'claude'
  process.env.ANTHROPIC_API_KEY = 'ambient-key'
  testCleanup(t).after(() => {
    for (const name of [
      'INTAKE_CLAUDE_EXECUTABLE',
      'INTAKE_VM_API_KEY_PROVIDER',
      'ANTHROPIC_API_KEY',
    ]) {
      if (before[name] === undefined) delete process.env[name]
      else process.env[name] = before[name]
    }
  })
  // The runner drains a VM turn only when its own profile matches the attempt's.
  const fixture = await processingFixture({
    profileId: runSynthetic ? 'synthetic-session/1' : 'shared-vm-agent/1',
  })
  own(() => fixture.dispose())
  const capture = await fixture.seedCapture()
  const { job, attempt } = await lotSession(fixture, capture, capture.packetA, {
    state: 'queued',
    profile: runSynthetic
      ? { id: 'synthetic-session/1' }
      : {
          id: 'shared-vm-agent/1',
          agent: {
            provider: 'claude',
            authentication: 'api_key',
            model: 'claude-opus-5-5',
            effort: 'max',
          },
          settingsRevision: '1',
          stageInstructions,
        },
  })
  const sessionsRoot = join(root, 'guest-sessions')
  const log = join(root, 'events')
  await mkdir(join(sessionsRoot, job), { recursive: true, mode: 0o700 })
  await writeFile(join(sessionsRoot, job, 'fake-session.json'), JSON.stringify({ mode, log }))
  const tools = await startSessionToolServer({
    clock: systemClock,
    log: discardLog(systemClock),
    pool: fixture.runner.pool,
    config: fixture.config,
    statusIntervalMs: 0,
  })
  own(() => tools.close())
  const port = await freePort()
  const bridge = await startSessionBridge(join(root, 'bench-coordinator'), port)
  own(async () => {
    bridge.close()
  })
  const writer = rawOutput
    ? startRawOutputWriter(fixture.runner.pool, AbortSignal.timeout(60_000))
    : undefined
  // Released after the turn that writes through it, and before the fixture.
  own(async () => {
    await writer?.close()
  })
  const session = ownedTask(own, (signal) =>
    runSessionTurn(
      {
        pool: fixture.runner.pool,
        config: fixture.config,
        host: { stateRoot: root, env: {}, claudeExecutable: '/unused', codexExecutable: '/unused' },
        toolUrl: tools.url,
        drivers: { [runSynthetic ? 'synthetic-session/1' : 'shared-vm-agent/1']: bridge.driver },
        ...(writer ? { rawOutputWriter: writer } : {}),
      },
      attempt,
      AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    ),
  )
  // The manifest's guest, started for this turn.
  const { socket, binding } = await laneGuest(
    t,
    { port, root },
    runSynthetic ? 'none' : 'claude-key',
    'plain',
  )
  own(async () => {
    socket.destroy()
  })
  // A refused guest has its connection closed, so its side may fail too.
  const [served, outcome] = await Promise.allSettled([
    serveGuestTurn(socket, {
      lane: binding,
      provider: runSynthetic ? undefined : 'claude',
      isolated: false,
      reapProof: false,
      sessionsRoot,
      reapPath: join(root, 'reap'),
      policyPath: join(root, 'policy.json'),
      runNative:
        runNative ??
        ((context, opening, request) => nativeTurn(context, opening, request, false, 'file', root)),
      runSynthetic,
    }),
    session,
  ])
  await writer?.idle()
  await writer?.close()
  const records = await fixture.db.pool.query<{ capture: string; settled_state: string }>(
    'SELECT capture, settled_state FROM agent_session_raw_output WHERE attempt_id=$1',
    [attempt],
  )
  const row = await fixture.db.pool.query<{ sent_effort: string | null }>(
    'SELECT sent_effort FROM agent_session WHERE attempt_id=$1',
    [attempt],
  )
  const events = (await readFile(log, 'utf8').catch(() => ''))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
  // The guest's journal for this turn: the command digest, then the outcome it recorded.
  const turns = (await readdir(join(sessionsRoot, job))).filter((name) =>
    name.startsWith(attempt + '-'),
  )
  const journal =
    turns.length === 1 ? await readFile(join(sessionsRoot, job, turns[0]), 'utf8') : ''
  return {
    served,
    outcome,
    sentEffort: row.rows[0].sent_effort,
    events,
    journal,
    records: records.rows,
  }
}
