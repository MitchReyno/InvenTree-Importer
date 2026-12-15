import { useSystemClock } from '#test/support/clocks.ts'
import { discardLog } from '#/events/log.ts'
import { systemClock } from '#/time/clock.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import sharp from 'sharp'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import { readMediaStoreIdentity } from '#/media/store-identity.service.ts'
import { BlobStore } from '#/media/blob-store.service.ts'
import { grantMedia } from '#/media/grants.ts'
import { grantProjection } from '#/operations/grants.ts'
import { grantCaptureRead } from '#/capture/grants.ts'
import { captureService } from '#/capture/capture.service.ts'
import { mediaService } from '#/media/media.service.ts'
import { processMediaCommand } from '#/media/worker.service.ts'
import { database } from '#/db/database.ts'
import { isolatedDatabase, seedAuthority } from '#test/support/database.ts'
import { standInDispatcher } from '#test/support/stand-in-dispatcher.ts'
import { describe } from 'node:test'

useSystemClock()

describe('media-busy-decoder', () => {
  const image = process.env.INTAKE_MEDIA_DECODER_IMAGE
  const skip = image ? false : 'Explicit decoder image needed for PG/decoder boundary'
  /** A well-formed image reference for cases that never reach a decoder. */
  const unusedImage = `sha256:${'0'.repeat(64)}`

  /**
   * A batch with uploaded photos and media workers under their own login, limited to as many
   * connections as workers, so a worker that needs a second connection fails.
   */
  async function busyFixture(workers: number, run: (fixture: BusyFixture) => Promise<void>) {
    const db = await isolatedDatabase()
    const identity = await seedAuthority(db.pool)
    const root = await realpath(await mkdtemp(join(tmpdir(), 'intake-busy-decoder-')))
    const store = await BlobStore.initialize(root, await readMediaStoreIdentity(db.pool))
    const binding = {
      actorId: identity.actor,
      targetId: identity.target,
      targetContextId: identity.context,
    }
    const name = `intake_busy_${randomUUID().replaceAll('-', '')}`
    const password = randomUUID()
    await db.pool.query(
      `CREATE ROLE ${name} LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE CONNECTION LIMIT ${workers}`,
    )
    await grantProjection(db.pool, name)
    await grantCaptureRead(db.pool, name)
    await grantMedia(db.pool, name, 'decoder')
    const url = new URL(db.url)
    url.username = name
    url.password = password
    const pools = Array.from({ length: workers }, () => database(url.toString()))
    const dispatcher = await standInDispatcher()
    const previousSocket = process.env.INTAKE_MEDIA_DISPATCH_SOCKET
    process.env.INTAKE_MEDIA_DISPATCH_SOCKET = dispatcher.socket
    const repository = mediaService(db.pool, binding, store)
    try {
      const batch = (await captureService(db.pool, binding, undefined, systemClock).create(
        randomUUID(),
        {
          title: 'Busy decoder',
          note: '',
        },
      )) as CaptureSnapshotDto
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
          return processMediaCommand(pools[worker]!.pool, store, binding, image ?? unusedImage, {
            log: discardLog(systemClock),
          })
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
      await dispatcher.close()
      for (const worker of pools) {
        await worker.pool.end()
      }
      await db.pool.query(`DROP OWNED BY ${name}`)
      await db.pool.query(`DROP ROLE ${name}`)
      await db.dispose()
      await rm(root, { recursive: true, force: true })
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
        assert.equal(await work(), true, 'the worker took the command')
        assert.equal(dispatcher.replies.length, 1, 'one explicit refusal after admission')
        assert.ok(dispatcher.replies.every((reply) => reply === 'busy'))
        assert.equal((await version('IMG_4100')).state, 'queued')
        assert.deepEqual(await results(), [], 'nothing ran, so nothing is recorded as its outcome')

        dispatcher.set('free')
        assert.equal(await work(), true)
        const decoded = await version('IMG_4100')
        assert.equal(decoded.state, 'ready')
        assert.equal(decoded.pages.length, 1)
        assert.deepEqual(await results(), ['ready'])
        assert.equal(await work(), false, 'a decoded command is not taken again')
      })
    },
  )

  test('a decode whose dispatcher fails after a busy reply still ends interrupted for good', async () => {
    await busyFixture(1, async ({ dispatcher, upload, work, version, results }) => {
      await upload('IMG_4101')
      assert.equal(await work(), true)
      dispatcher.set('fail')
      assert.equal(await work(), true)
      assert.equal(dispatcher.replies[0], 'busy')
      assert.equal(dispatcher.replies.at(-1), 'fail')
      assert.equal((await version('IMG_4101')).state, 'interrupted')
      assert.deepEqual(await results(), ['interrupted'])

      dispatcher.set('free')
      assert.equal(await work(), false, 'an interrupted decode is never replayed')
    })
  })

  test('two workers looking at once never both take a deferred decode', { skip }, async () => {
    await busyFixture(2, async ({ dispatcher, upload, work, version, results }) => {
      await upload('IMG_4102')
      assert.equal(await work(0), true)
      assert.equal((await version('IMG_4102')).state, 'queued')

      dispatcher.set('free')
      const before = dispatcher.replies.length
      const outcomes = await Promise.all([work(0), work(1)])
      assert.deepEqual(outcomes.sort(), [false, true])
      assert.deepEqual(dispatcher.replies.slice(before), ['free'], 'one decode ran')
      assert.equal((await version('IMG_4102')).state, 'ready')
      assert.deepEqual(await results(), ['ready'])
    })
  })
})
