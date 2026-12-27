import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fakeRenderer, figureQuestion } from '#test/support/question-figures.ts'
import { requestDecode } from '#/media/dispatcher-client.ts'
import type { RenderView } from '#/media/figure-renders/figure-renders.service.ts'
import { runFigureRenderConsumer } from '#/media/figure-renders/figure-render-consumer.ts'
import { withFigureSession, accepted, fetched } from '#test/support/figure-session.ts'

useSystemClock()

describe('the figure render consumer', () => {
  test('an upload decode waiting on the dispatcher runs right after the render holding it', async () => {
    await withFigureSession(async (setup) => {
      const { tools, token, lot, photoFigure } = setup
      await fetched(setup, setup.photo)
      accepted(
        await tools.ask(
          token,
          figureQuestion(lot, [
            photoFigure(),
            photoFigure({ region: { x: 0, y: 0, width: 100, height: 80 } }),
            photoFigure({ region: { x: 2, y: 2, width: 100, height: 80 } }),
          ]),
        ),
      )
      // A dispatcher with one slot, as `dispatcher-main.ts` has, holding each decode 300 ms.
      const socketRoot = await mkdtemp(join(tmpdir(), 'dispatch-'))
      const socket = join(socketRoot, 'worker.sock')
      let busy = false
      const ran: string[] = []
      const dispatcher = createServer((req, res) => {
        if (busy) {
          req.resume()
          res.writeHead(503, { connection: 'close' }).end()
          return
        }
        busy = true
        const chunks: Buffer[] = []
        req.on('data', (chunk: Buffer) => chunks.push(chunk))
        req.on('end', () => {
          setTimeout(() => {
            ran.push(Buffer.concat(chunks).toString())
            busy = false
            res.writeHead(200).end('decoded')
          }, 300)
        })
      })
      await new Promise<void>((resolve) => dispatcher.listen(socket, resolve))
      // The consumer's renders go through the dispatcher without waiting, as the deployed one does.
      const fake = fakeRenderer()
      const throughDispatcher: RenderView = async (input) => {
        await requestDecode(socket, 'decoder', Buffer.from('render'), 0)
        return fake(input)
      }
      const stop = new AbortController()
      const running = runFigureRenderConsumer({
        pool: setup.media.pool,
        store: setup.store,
        binding: setup.binding,
        render: throughDispatcher,
        signal: stop.signal,
        pollMs: 50,
      })
      // Observed from the start, so a consumer failure is reported here rather than unhandled.
      let consumerSettled = false
      const consumerOutcome = running.then(
        () => undefined,
        (error: unknown) => error,
      )
      void consumerOutcome.then(() => {
        consumerSettled = true
      })
      const startupDeadline = Date.now() + 10_000
      let watching: ReturnType<typeof setInterval> | undefined
      const firstStarted = new Promise<void>((resolve, reject) => {
        watching = setInterval(() => {
          if (busy) {
            resolve()
          } else if (consumerSettled) {
            reject(new Error('the render consumer stopped before its first render'))
          } else if (Date.now() > startupDeadline) {
            reject(new Error('no render reached the dispatcher within 10 s'))
          }
        }, 5)
      })
      let consumerError: unknown
      try {
        await firstStarted
        // An upload's decode arrives while the first render holds the slot.
        const upload = await requestDecode(socket, 'decoder', Buffer.from('upload'))
        assert.strictEqual(upload.toString(), 'decoded')
        for (let tries = 0; ran.length < 4 && tries < 200; tries += 1) {
          await new Promise((resolve) => setTimeout(resolve, 50))
        }
      } finally {
        clearInterval(watching)
        stop.abort()
        consumerError = await consumerOutcome
        await new Promise((resolve) => dispatcher.close(resolve))
        await rm(socketRoot, { recursive: true, force: true })
      }
      assert.strictEqual(consumerError, undefined)
      // The consumer pauses after each render, so the waiting upload takes the next turn.
      assert.deepEqual(ran, ['render', 'upload', 'render', 'render'])
    })
  })

  test('a render consumer whose subscription is refused or loses its connection fails and discards it', async () => {
    for (const failure of ['refused', 'lost'] as const) {
      await withFigureSession(async (setup) => {
        const releases: (Error | boolean | undefined)[] = []
        let releaseReal: ((error?: Error | boolean) => void) | undefined
        const failing = new Proxy(setup.media.pool, {
          get(target, property) {
            if (property === 'connect') {
              return async () => {
                const client = await target.connect()
                const release = client.release.bind(client)
                releaseReal = release
                client.release = (error?: Error | boolean) => {
                  releases.push(error)
                  release(error)
                }
                ;(client as { query: unknown }).query = async () => {
                  if (failure === 'refused') {
                    throw new Error('listen_refused')
                  }
                  // As pg reports a lost socket: an `error` event on the client, then the query fails.
                  setImmediate(() => client.emit('error', new Error('connection_lost')))
                  await new Promise((resolve) => setTimeout(resolve, 20))
                  throw new Error('Connection terminated unexpectedly')
                }
                return client
              }
            }
            const value: unknown = Reflect.get(target, property, target)
            return typeof value === 'function' ? value.bind(target) : value
          },
        })
        try {
          await expect(
            runFigureRenderConsumer({
              pool: failing,
              store: setup.store,
              binding: setup.binding,
              render: fakeRenderer(),
              signal: new AbortController().signal,
            }),
          ).rejects.toThrow(failure === 'refused' ? /listen_refused/ : /connection_lost/)
          // Still running here: a lost connection reached the consumer, not the process.
          assert.deepEqual(releases, [true], failure)
        } finally {
          // A connection the consumer kept would hold the fixture's teardown.
          if (!releases.length) {
            releaseReal?.(true)
          }
        }
      })
    }
  })
})
