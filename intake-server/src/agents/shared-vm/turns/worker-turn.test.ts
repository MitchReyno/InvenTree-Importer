import { once } from 'node:events'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { connect, createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RawOutputCaptureDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { afterEach, assert, describe, expect, test, vi } from 'vitest'
import { NativeSessionError } from '#/agents/failures/failure-model.ts'
import { ResearchReapPendingError } from '#/agents/reap-pending.ts'
import { SessionResumeUnavailable } from '#/agents/session/session-adapters.ts'
import { Frames } from '#/agents/shared-vm/frames.ts'
import type { TurnCredential } from '#/agents/shared-vm/lane-binding.ts'
import { decodeSessionInput } from '#/processing/session-input.ts'
import { clock } from '#/time/clock.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { lotInput } from '#test/support/fake-lot-work.ts'
import type { nativeTurn } from './native-turn.ts'
import { openToolWorker, runToolWorker, type ToolWorkerOptions } from './worker-turn.ts'

useSystemClock()

const LINEAGE = testId('2', 1)
const CREDENTIAL: TurnCredential = {
  route: 'claude',
  version_id: 'a'.repeat(32),
  run_id: testId('5', 1),
}
const totals = { bytes_read: 0, bytes_kept: 0, bytes_omitted: 0, bytes_refused: 0 }
const CAPTURE: RawOutputCaptureDto = {
  stdout: { text: '', ...totals, lines_read: 0, lines_omitted: 0 },
  stderr: { text: '', ...totals },
  redactions: 0,
  incomplete: false,
}

type Native = typeof nativeTurn

/** A tool worker for Claude's subscription, and its supervisor's end of the connection. */
async function world(t: TestHooks, native: Native, options: Partial<ToolWorkerOptions> = {}) {
  const sessionsRoot = await mkdtemp(join(tmpdir(), 'worker-turn-'))
  testCleanup(t).after(() => rm(sessionsRoot, { recursive: true, force: true }))
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const closed = { proxy: 0 }
  const done = runToolWorker({
    credential: CREDENTIAL,
    provider: 'claude',
    delivery: 'file',
    server,
    proxy: { close: () => (closed.proxy += 1) },
    sessionsRoot,
    runNative: native,
    rawOutputHandshake: true,
    ...options,
  })
  const supervisor = connect((server.address() as AddressInfo).port, '127.0.0.1')
  await once(supervisor, 'connect')
  testCleanup(t).after(() => supervisor.destroy())
  const frames = new Frames(supervisor)
  const { bytes, digest } = lotInput(testId('1', 1))
  const command = {
    manifest: decodeSessionInput(bytes, digest),
    identity: { lineage: LINEAGE },
    credential: CREDENTIAL,
    opening: { text: 'Begin.' },
  }
  return {
    closed,
    command,
    done,
    /** Sends the turn's command, with what the test changes. */
    begin: (change: object = {}) => frames.send({ ...command, ...change }),
    frames,
    sessionsRoot,
    server,
    supervisor,
  }
}

/** The frames left until the worker ends the connection. */
async function rest(frames: Frames) {
  const read: unknown[] = []
  for (;;) {
    try {
      read.push(await frames.read())
    } catch (error) {
      assert.strictEqual((error as Error).message, 'runner_disconnected')
      return read
    }
  }
}

describe('worker-turn', () => {
  afterEach(() => vi.unstubAllEnvs())

  test('runs the turn it is sent in the session’s own folder, then says it is done', async (t) => {
    const seen: Parameters<Native>[] = []
    const { begin, closed, command, done, frames, server, sessionsRoot } = await world(
      t,
      async (...args) => {
        seen.push(args)
        assert.strictEqual(closed.proxy, 0, 'its provider is still reachable')
      },
    )
    await begin()

    assert.deepEqual(await rest(frames), [{ outcome: 'done' }])
    await done

    const [context, opening, , delivery] = seen[0]!
    assert.deepInclude(context, {
      cwd: join(sessionsRoot, LINEAGE),
      identity: command.identity as never,
    })
    assert.notProperty(context, 'rawOutput')
    assert.deepEqual([opening, delivery], [command.opening as never, 'file'])
    assert.strictEqual((await stat(context.cwd)).mode & 0o777, 0o700)
    assert.strictEqual(closed.proxy, 1)
    assert.isFalse(server.listening, 'it takes one connection')
  })

  test('its requests reach the supervisor one at a time', async (t) => {
    const answers: unknown[] = []
    const { begin, done, frames } = await world(t, async (_context, _opening, request) => {
      const asked = [request({ n: 1 }), request({ n: 2 })]
      answers.push(...(await Promise.all(asked)))
    })
    await begin()

    assert.deepEqual(await frames.read(), { request: { n: 1 } })
    await frames.send({ answer: 1 })
    assert.deepEqual(await frames.read(), { request: { n: 2 } })
    await frames.send({ answer: 2 })

    assert.deepEqual(await rest(frames), [{ outcome: 'done' }])
    await done
    assert.deepEqual(answers, [{ answer: 1 }, { answer: 2 }])
  })

  test('a turn that fails says how, and its worker still ends cleanly', async (t) => {
    const { begin, closed, done, frames } = await world(t, async () => {
      throw new NativeSessionError('agent_login_required')
    })
    await begin()

    assert.deepInclude((await rest(frames))[0], { outcome: 'agent_login_required' })
    await done
    assert.strictEqual(closed.proxy, 1)
  })

  test('a command for another run, credential, provider or session starts nothing', async (t) => {
    let started = 0
    const native: Native = async () => {
      started += 1
    }
    const refused = async (change: object, options: Partial<ToolWorkerOptions> = {}) => {
      const { begin, done, frames } = await world(t, native, options)
      await begin(change)
      const read = await rest(frames)
      await done
      assert.lengthOf(read, 1)
      assert.deepInclude(read[0], { outcome: 'agent_turn_failed' }, JSON.stringify(change))
    }
    const { manifest } = (await world(t, native)).command

    await refused({ credential: { ...CREDENTIAL, run_id: testId('5', 2) } })
    await refused({ credential: { ...CREDENTIAL, version_id: 'c'.repeat(32) } })
    await refused({ credential: undefined })
    const missing = { ...CREDENTIAL, version_id: null }
    await refused({ credential: missing }, { credential: missing })
    await refused({}, { provider: 'codex' })
    await refused({}, { authentication: 'api_key' })
    await refused({ manifest: { ...manifest, stage: 'unknown' } })
    await refused({ identity: { lineage: '../../etc' } })
    assert.strictEqual(started, 0)
  })

  test('a process whose end is not confirmed sends no outcome', async (t) => {
    const { begin, closed, done, frames } = await world(t, async () => {
      throw new ResearchReapPendingError()
    })
    await begin()

    assert.deepEqual(await rest(frames), [])
    await done
    assert.strictEqual(closed.proxy, 1)
  })

  test('a supervisor that goes away stops the turn', async (t) => {
    let stopped = false
    const { begin, done, supervisor } = await world(t, async ({ signal }) => {
      supervisor.destroy()
      await new Promise<void>((resolve) => {
        signal.addEventListener('abort', () => resolve(), { once: true })
      })
      stopped = true
    })
    await begin()

    await done
    assert.isTrue(stopped)
  })

  describe('raw output', () => {
    const asked = { raw_output: { cutoff_ms: 60_000 } }
    /** A turn whose CLI printed `CAPTURE`, and how it ended. */
    const printing =
      (taken: { finalized: number }, error?: Error): Native =>
      async ({ rawOutput }) => {
        rawOutput?.collect({
          provider: 'claude',
          finalize: async (_stop, cutoff) => {
            taken.finalized += 1
            const left = cutoff - clock.now()
            assert.isTrue(left > 0 && left <= 60_000, 'the time its supervisor gave')
            return CAPTURE
          },
        })
        if (error) {
          throw error
        }
      }

    test('follows the outcome, of a failed turn too', async (t) => {
      for (const [error, outcome] of [
        [undefined, 'done'],
        [new Error('broken'), 'agent_turn_failed'],
      ] as const) {
        const { begin, done, frames } = await world(t, printing({ finalized: 0 }, error))
        await begin(asked)

        const [end, trailer] = await rest(frames)
        assert.deepInclude(end, { outcome })
        assert.deepEqual(trailer, { raw_output: CAPTURE })
        await done
      }
    })

    test('is kept only where both ends asked for it, and the turn ended', async (t) => {
      const taken = { finalized: 0 }
      for (const [options, change, error] of [
        [{ rawOutputHandshake: false }, asked, undefined],
        [{}, {}, undefined],
        [{}, { raw_output: { cutoff_ms: 'soon' } }, undefined],
        [{}, asked, new ResearchReapPendingError()],
      ] as const) {
        const { begin, done, frames } = await world(t, printing(taken, error), options)
        await begin(change)
        assert.isFalse((await rest(frames)).some((frame) => 'raw_output' in (frame as object)))
        await done
      }
      assert.strictEqual(taken.finalized, 0)
    })
  })

  test('the worker’s own turn refuses a conversation this guest never admitted', async (t) => {
    // Named as the keeper mounts them (`container-specs.mjs`), under a root of its own.
    const root = await mkdtemp(join(tmpdir(), 'wt-'))
    testCleanup(t).after(() => rm(root, { recursive: true, force: true }))
    const cwd = join(root, 'home/node/sessions', LINEAGE)
    for (const path of [
      'run/turn',
      'run/egress',
      'run/api-key',
      'home/node/.claude',
      'home/node/sessions/provider',
    ]) {
      await mkdir(join(root, path), { recursive: true })
    }
    await mkdir(cwd)
    await writeFile(join(root, 'run/api-key/secret'), 'synthetic-only')
    vi.stubEnv('INTAKE_VM_API_KEY_PROVIDER', 'claude')
    vi.stubEnv('INTAKE_VM_RUN_ID', CREDENTIAL.run_id)
    vi.stubEnv('INTAKE_VM_LANE_SELECTOR', 'default')
    vi.stubEnv('INTAKE_VM_CREDENTIAL_VERSION', CREDENTIAL.version_id!)
    vi.stubEnv('INTAKE_VM_CREDENTIAL_MISSING', '0')
    const worker = await openToolWorker(root, 0)
    testCleanup(t).after(() => {
      worker.proxy.close()
      worker.server.close()
    })
    assert.deepEqual(worker.credential, { ...CREDENTIAL, route: 'claude-key' })

    const { bytes, digest } = lotInput(testId('1', 1))
    const agent = { provider: 'claude', authentication: 'api_key', model: 'haiku' } as const
    const sent: unknown[] = []
    // It is refused before any CLI starts, so nothing is reported as started or done.
    await expect(
      worker.runNative!(
        {
          manifest: { ...decodeSessionInput(bytes, digest), agent },
          cwd,
          signal: new AbortController().signal,
        } as Parameters<Native>[0],
        { resume: testId('6', 1), text: 'Go on.', instructions: '', tools: [] },
        async (body) => {
          sent.push(body)
          return {}
        },
        worker.delivery,
      ),
    ).rejects.toThrow(SessionResumeUnavailable)
    assert.deepEqual(sent, [])
  })
})
