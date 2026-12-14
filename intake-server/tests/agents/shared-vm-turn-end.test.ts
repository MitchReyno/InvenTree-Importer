// Characterizes what each VM hop writes and reads at a turn's end: the tool worker's frame and
// the supervisor's reading of it, the guest's final frame and the coordinator's reading of it,
// and the probe answer. Expected values are written out; none is computed by the code under test.
// Each fixture row names its source: `produced` cites the code that sends it today, and
// `injected` marks input no current sender produces (a newer or forged peer, or a mutated error).
import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createConnection } from 'node:net'
import { deferred } from '@invimport/test-kit'
import { ResearchReapPendingError } from '#/research/errors.ts'
import { frameBytes, toolWorker, viaProxy } from '#test/support/vm-wire.ts'
import { testScope } from '#test/support/test-scope.ts'
import { decoded, SENT, RECEIVED, supervisorReads } from '#test/support/turn-end-fixtures.ts'

describe('shared-vm-turn-end', () => {
  /** A frame's bytes on the wire: a four-byte big-endian length, then the JSON. */
  test("the tool worker's frame for each end, sent before it ends the connection and closes its proxy", async (t) => {
    const scope = testScope(t)
    const ends = async (error: unknown) => {
      const worker = await toolWorker(scope, () => async () => {
        if (error !== undefined) {
          throw error
        }
      })
      const frame = await worker.peer.rawFrame()
      assert.deepEqual(await worker.peer.end(), Buffer.alloc(0))
      await worker.running
      return { frame, events: worker.events }
    }
    const expected = (frame: Record<string, unknown>) => ({
      frame: frameBytes(frame),
      events: ['frame ' + JSON.stringify(frame), 'socket end', 'proxy closed'],
    })

    assert.deepEqual(await ends(undefined), expected({ outcome: 'done' }))
    for (const sent of SENT) {
      assert.deepEqual(await ends(sent.error), expected(sent.worker), sent.name)
    }

    // A pending reap sends nothing, so the supervisor confirms the reap itself.
    const reaping = await toolWorker(scope, () => async () => {
      throw new ResearchReapPendingError()
    })
    assert.deepEqual(await reaping.peer.end(), Buffer.alloc(0))
    await reaping.running
    assert.deepEqual(reaping.events, ['socket end', 'proxy closed'])
  })

  test("the tool worker keeps its proxy through a held request, until its turn's end is sent", async (t) => {
    const scope = testScope(t)
    const proxied: string[] = []
    const events: string[] = []
    const worker = await toolWorker(scope, (port) => async (_context, _opening, request) => {
      proxied.push(await viaProxy(scope, port))
      // A progress request (native-turn.ts:104), without its optional fields.
      const reply = await request({ progress: true })
      events.push('reply ' + JSON.stringify(reply))
      proxied.push(await viaProxy(scope, port))
    })
    assert.deepEqual(await worker.peer.frame(), { request: { progress: true } })

    // Held at the request: the worker has sent nothing more, and its proxy still relays.
    assert.equal(await viaProxy(scope, worker.port), 'pong')
    assert.deepEqual(worker.events, ['frame {"request":{"progress":true}}'])

    // The coordinator's reply to progress (coordinator.ts), relayed by the supervisor.
    worker.peer.send({ ok: true })
    assert.deepEqual(await worker.peer.rawFrame(), frameBytes({ outcome: 'done' }))
    assert.deepEqual(await worker.peer.end(), Buffer.alloc(0))
    await worker.running
    assert.deepEqual(events, ['reply {"ok":true}'])
    assert.deepEqual(proxied, ['pong', 'pong'])
    assert.deepEqual(worker.events, [
      'frame {"request":{"progress":true}}',
      'frame {"outcome":"done"}',
      'socket end',
      'proxy closed',
    ])
    // The real proxy's listener closes once the turn's end and the socket's end are sent.
    await worker.proxyClosed
  })

  test('the tool worker takes one connection: its listener stops once it has accepted it', async (t) => {
    const scope = testScope(t)
    const started = deferred()
    const release = deferred()
    const worker = await toolWorker(scope, () => async () => {
      started.resolve()
      await release.promise
    })
    await started.promise
    await assert.rejects(
      new Promise((settle, fail) => {
        const second = createConnection(worker.socketPath)
        second.once('connect', () => {
          second.destroy()
          settle(undefined)
        })
        second.once('error', fail)
      }),
      (error: NodeJS.ErrnoException) => ['ENOENT', 'ECONNREFUSED'].includes(error.code ?? ''),
    )
    release.resolve()
    assert.deepEqual(await worker.peer.rawFrame(), frameBytes({ outcome: 'done' }))
    assert.deepEqual(await worker.peer.end(), Buffer.alloc(0))
    await worker.running
  })

  test(
    "a supervisor that disconnects mid-turn aborts the worker's turn before its proxy closes",
    { timeout: 20_000 },
    async (t) => {
      const scope = testScope(t)
      const started = deferred()
      const worker = await toolWorker(scope, () => async (context) => {
        started.resolve()
        await new Promise((settle) => context.signal.addEventListener('abort', settle))
        worker.events.push('turn aborted')
        throw new Error('turn_cancelled')
      })
      await started.promise
      worker.supervisor.destroy()
      await worker.running
      // Node ends the worker's side when the supervisor goes, and refuses the failure frame as a
      // write after that end, so it never reaches the wire. The turn aborts before the proxy closes.
      assert.deepEqual(worker.events, ['socket end', 'turn aborted', 'socket end', 'proxy closed'])
    },
  )

  test("the supervisor's reading of each worker frame", async (t) => {
    const scope = testScope(t)
    assert.deepEqual(decoded(await supervisorReads(scope, { outcome: 'done' })), {
      settled: 'done',
    })
    for (const received of RECEIVED) {
      const error = await supervisorReads(scope, received.fields)
      assert.deepEqual(decoded(error), received.worker, received.name)
    }
  })
})
