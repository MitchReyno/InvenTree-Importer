import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { processMediaCommand } from '#/media/worker.service.ts'
import { database } from '#/db/database.ts'
import { mediaWorld } from '#test/support/media-world.ts'
import { standInDispatcher } from '#test/support/stand-in-dispatcher.ts'

useSystemClock()

describe('media-busy-decoder', () => {
  const image = process.env.INTAKE_MEDIA_DECODER_IMAGE
  // 'Explicit decoder image needed for PG/decoder boundary'
  const skip = !image
  /** A well-formed image reference for cases that never reach a decoder. */
  const unusedImage = `sha256:${'0'.repeat(64)}`

  /**
   * A batch with uploaded photos and media workers under their own login, limited to as many
   * connections as workers, so a worker that needs a second connection fails.
   */
  async function busyFixture(workers: number, run: (fixture: BusyFixture) => Promise<void>) {
    const world = await mediaWorld({
      directoryPrefix: 'intake-busy-decoder-',
      roles: [
        {
          purpose: 'decoder',
          connectionLimit: workers,
          before: ['projection', 'capture-read'],
        },
      ],
    })
    const { db, store, binding } = world
    const pools = Array.from({ length: workers }, () => database(world.role(0).url))
    const previousSocket = process.env.INTAKE_MEDIA_DISPATCH_SOCKET
    let dispatcher: Awaited<ReturnType<typeof standInDispatcher>> | undefined
    try {
      dispatcher = await standInDispatcher()
      process.env.INTAKE_MEDIA_DISPATCH_SOCKET = dispatcher.socket
      const repository = world.media
      const batch = (await world.capture.create(randomUUID(), {
        title: 'Busy decoder',
        note: '',
      })) as CaptureSnapshotDto
      let revision = 1
      await run({
        dispatcher,
        async upload(label: string) {
          const bytes = await sharp({
            create: { width: 6, height: 4, channels: 3, background: '#406080' },
          })
            .png()
            .toBuffer()
          await repository.upload(batch.id, randomUUID(), String(revision++), label, bytes)
        },
        work(worker = 0) {
          return processMediaCommand(pools[worker]!.pool, store, binding, image ?? unusedImage, {})
        },
        async version(label: string) {
          const snapshot = await repository.snapshot(batch.id)
          const evidence = snapshot.evidence.find((item) => item.label === label)!
          return evidence.versions[0]!
        },
        async results() {
          const rows = await db.pool.query<{ state: string }>(
            'SELECT state FROM media_decode_result ORDER BY created_at',
          )
          return rows.rows.map((row) => row.state)
        },
      })
    } finally {
      if (previousSocket === undefined) {
        delete process.env.INTAKE_MEDIA_DISPATCH_SOCKET
      } else {
        process.env.INTAKE_MEDIA_DISPATCH_SOCKET = previousSocket
      }
      await dispatcher?.close()
      for (const worker of pools) {
        await worker.pool.end()
      }
      await world.close()
    }
  }

  interface BusyFixture {
    dispatcher: Awaited<ReturnType<typeof standInDispatcher>>
    upload: (label: string) => Promise<void>
    work: (worker?: number) => Promise<boolean>
    version: (label: string) => Promise<{ state: string; pages: unknown[] }>
    results: () => Promise<string[]>
  }

  test(
    'a decode that finds the dispatcher busy throughout stays queued, and the next worker run decodes it',
    { skip },
    async () => {
      await busyFixture(1, async ({ dispatcher, upload, work, version, results }) => {
        await upload('IMG_4100')
        assert.strictEqual(await work(), true, 'the worker took the command')
        assert.strictEqual(dispatcher.replies.length, 1, 'one explicit refusal after admission')
        assert.ok(dispatcher.replies.every((reply) => reply === 'busy'))
        assert.strictEqual((await version('IMG_4100')).state, 'queued')
        assert.deepEqual(await results(), [], 'nothing ran, so nothing is recorded as its outcome')

        dispatcher.set('free')
        assert.strictEqual(await work(), true)
        const decoded = await version('IMG_4100')
        assert.strictEqual(decoded.state, 'ready')
        assert.strictEqual(decoded.pages.length, 1)
        assert.deepEqual(await results(), ['ready'])
        assert.strictEqual(await work(), false, 'a decoded command is not taken again')
      })
    },
  )

  test('a decode whose dispatcher fails after a busy reply still ends interrupted for good', async () => {
    await busyFixture(1, async ({ dispatcher, upload, work, version, results }) => {
      await upload('IMG_4101')
      assert.strictEqual(await work(), true)
      dispatcher.set('fail')
      assert.strictEqual(await work(), true)
      assert.strictEqual(dispatcher.replies[0], 'busy')
      assert.strictEqual(dispatcher.replies.at(-1), 'fail')
      assert.strictEqual((await version('IMG_4101')).state, 'interrupted')
      assert.deepEqual(await results(), ['interrupted'])

      dispatcher.set('free')
      assert.strictEqual(await work(), false, 'an interrupted decode is never replayed')
    })
  })

  test('two workers looking at once never both take a deferred decode', { skip }, async () => {
    await busyFixture(2, async ({ dispatcher, upload, work, version, results }) => {
      await upload('IMG_4102')
      assert.strictEqual(await work(0), true)
      assert.strictEqual((await version('IMG_4102')).state, 'queued')

      dispatcher.set('free')
      const before = dispatcher.replies.length
      const outcomes = await Promise.all([work(0), work(1)])
      assert.deepEqual(outcomes.sort(), [false, true])
      assert.deepEqual(dispatcher.replies.slice(before), ['free'], 'one decode ran')
      assert.strictEqual((await version('IMG_4102')).state, 'ready')
      assert.deepEqual(await results(), ['ready'])
    })
  })
})
