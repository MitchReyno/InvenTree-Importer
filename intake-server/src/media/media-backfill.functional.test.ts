import { useSystemClock, withClock } from '#test/support/clocks.ts'
import { systemClock } from '#/time/clock.ts'
import { assert, expect, afterAll, beforeAll, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { chmod, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import pg from 'pg'
import sharp from 'sharp'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import type { BlobStore } from './blobs/blob-store.service.ts'
import { mediaContent } from '#/media/content.service.ts'
import { withDecoderAdmission } from '#/media/decoder-admission.ts'
import { backfillRenditions, backfillRuns, mediaWorkerStep } from '#/media/backfill.service.ts'
import { captureLogs } from '#test/support/logs.ts'
import { database } from '#/db/database.ts'
import { mediaWorld } from '#test/support/media-world.ts'
import { decodeQueuedMedia } from '#test/support/media-decode.ts'
import { installPrivateDispatcher } from '#test/support/stand-in-dispatcher.ts'

useSystemClock()

describe('media-backfill', () => {
  const image = process.env.INTAKE_MEDIA_DECODER_IMAGE
  // 'Explicit decoder image needed for PG/decoder boundary'
  const skip = !image
  /** A well-formed image reference that no container can run, so the render is interrupted. */
  const missingImage = `sha256:${'0'.repeat(64)}`

  function jpeg(width: number, height: number) {
    return sharp({ create: { width, height, channels: 3, background: '#406080' } })
      .jpeg()
      .toBuffer()
  }

  // No test here is about admission, so the file admits through a private dispatcher, which its own
  // hooks remove whatever happens to a fixture.
  let restoreDispatcher: (() => Promise<void>) | undefined
  beforeAll(async () => {
    restoreDispatcher = await installPrivateDispatcher()
  })
  afterAll(() => restoreDispatcher?.())

  /** Decoded media with its renditions removed, as if it were decoded before renditions existed. */
  async function retainedFixture() {
    const world = await mediaWorld({
      directoryPrefix: 'intake-backfill-',
      roles: [
        {
          purpose: 'decoder',
          connectionLimit: 4,
          before: ['projection', 'capture-read'],
        },
      ],
    })
    const { db, root, store, binding, identity } = world
    const decoder = database(world.role(0).url)
    const repository = world.media
    const capture = world.capture
    let batch: CaptureSnapshotDto
    try {
      batch = (await capture.create(randomUUID(), {
        title: 'Retained',
        note: '',
      })) as CaptureSnapshotDto
    } catch (error) {
      await decoder.pool.end()
      await world.close()
      throw error
    }
    let revision = 1
    async function upload(label: string, bytes: Buffer) {
      await repository.upload(batch.id, randomUUID(), String(revision++), label, bytes)
      await decodeQueuedMedia(decoder.pool, store, binding, image!)
    }
    async function forgetRenditions() {
      const client = await db.pool.connect()
      try {
        await client.query('BEGIN')
        await client.query(
          'ALTER TABLE media_preview_rendition DISABLE TRIGGER media_preview_rendition_immutable',
        )
        await client.query('DELETE FROM media_preview_rendition')
        await client.query(
          'ALTER TABLE media_preview_rendition ENABLE TRIGGER media_preview_rendition_immutable',
        )
        await client.query('COMMIT')
      } finally {
        client.release()
      }
    }
    async function counts() {
      const result = await db.pool.query<Record<string, number>>(
        `SELECT (SELECT count(*)::int FROM media_version) AS versions,
              (SELECT count(*)::int FROM media_decode_command) AS commands,
              (SELECT count(*)::int FROM media_decode_result) AS results,
              (SELECT count(*)::int FROM media_preview) AS previews,
              (SELECT count(*)::int FROM media_preview_rendition) AS renditions`,
      )
      return result.rows[0]
    }
    async function attempts() {
      return (
        await db.pool.query<{ outcome: string; attempt: number }>(
          'SELECT outcome,attempt FROM media_rendition_backfill ORDER BY attempt',
        )
      ).rows
    }
    async function dispose() {
      await decoder.pool.end()
      await world.close()
    }
    return {
      db,
      store,
      root,
      binding,
      identity,
      batch,
      repository,
      decoder: decoder.pool,
      upload,
      forgetRenditions,
      counts,
      attempts,
      dispose,
    }
  }

  const later = (minutes: number) => () => new Date(Date.now() + minutes * 60 * 1000)
  /** Runs `work` with the wall date stepped, as a later pass sees it; other readings stay real. */
  const steppedTo = <T>(wallNow: (() => Date) | undefined, work: () => Promise<T>) =>
    wallNow ? withClock({ ...systemClock, wallNow }, work) : work()

  test(
    'a retained page gains its renditions without touching previews, versions or commands',
    { skip },
    async () => {
      const fixture = await retainedFixture()
      try {
        await fixture.upload('Photo', await jpeg(2400, 1600))
        await fixture.forgetRenditions()
        const before = await fixture.repository.snapshot(fixture.batch.id)
        const page = before.evidence[0].versions[0].pages[0]
        const content = mediaContent(fixture.db.pool, fixture.binding, fixture.store)
        const fallback = await content.preview(fixture.batch.id, page.preview_id, 'thumb')
        assert.strictEqual(fallback.rendition, false)
        const counted = await fixture.counts()

        assert.strictEqual(
          await backfillRenditions(fixture.decoder, fixture.store, fixture.binding, image!),
          'completed',
        )
        const after = await fixture.repository.snapshot(fixture.batch.id)
        assert.deepEqual(after.evidence[0].versions[0].pages, before.evidence[0].versions[0].pages)
        assert.deepEqual(await fixture.counts(), { ...counted, renditions: 3 })
        assert.deepEqual(await fixture.attempts(), [{ outcome: 'completed', attempt: 1 }])
        // The same size request now serves the WebP rendition instead of the full page.
        const sized = await content.preview(fixture.batch.id, page.preview_id, 'thumb')
        assert.strictEqual(sized.rendition, true)
        assert.strictEqual((await sharp(sized.bytes).metadata()).format, 'webp')
        const full = await content.preview(fixture.batch.id, page.preview_id, 'full')
        assert.strictEqual(full.digest, fallback.digest)
        assert.strictEqual(
          await backfillRenditions(fixture.decoder, fixture.store, fixture.binding, image!),
          null,
        )
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'small pages are never selected, and each page is judged by its own dimensions',
    { skip },
    async () => {
      const fixture = await retainedFixture()
      try {
        await fixture.upload(
          'Small',
          await sharp({ create: { width: 300, height: 200, channels: 3, background: '#fff' } })
            .png()
            .toBuffer(),
        )
        await fixture.upload('Medium', await jpeg(900, 600))
        await fixture.forgetRenditions()
        assert.strictEqual(
          await backfillRenditions(fixture.decoder, fixture.store, fixture.binding, image!),
          'completed',
        )
        for (let index = 0; index < 3; index++) {
          assert.strictEqual(
            await backfillRenditions(fixture.decoder, fixture.store, fixture.binding, image!),
            null,
          )
        }
        assert.deepEqual(await fixture.attempts(), [{ outcome: 'completed', attempt: 1 }])
        const sizes = await fixture.db.pool.query<{ size: string }>(
          'SELECT size FROM media_preview_rendition',
        )
        assert.deepEqual(
          sizes.rows.map((row) => row.size),
          ['thumb'],
        )
      } finally {
        await fixture.dispose()
      }
    },
  )

  test('a waiting decode always runs before a backfill', { skip }, async () => {
    const fixture = await retainedFixture()
    try {
      await fixture.upload('Retained', await jpeg(2400, 1600))
      await fixture.forgetRenditions()
      await fixture.repository.upload(
        fixture.batch.id,
        randomUUID(),
        '2',
        'New upload',
        await jpeg(1200, 800),
      )
      assert.strictEqual(
        await mediaWorkerStep(fixture.decoder, fixture.store, fixture.binding, image!),
        'decoded',
      )
      // The decode finished before any backfill ran.
      const decoded = (await fixture.repository.snapshot(fixture.batch.id)).evidence.find(
        (item) => item.label === 'New upload',
      )!
      assert.strictEqual(decoded.versions[0].state, 'ready')
      assert.strictEqual(
        await mediaWorkerStep(fixture.decoder, fixture.store, fixture.binding, image!),
        'completed',
      )
      assert.strictEqual(
        await mediaWorkerStep(fixture.decoder, fixture.store, fixture.binding, image!),
        'idle',
      )
    } finally {
      await fixture.dispose()
    }
  })

  test(
    'an interruption backs off, retries on a later run, and stops after three attempts',
    { skip },
    async () => {
      const fixture = await retainedFixture()
      try {
        await fixture.upload('Photo', await jpeg(2400, 1600))
        await fixture.forgetRenditions()
        const run = (target: string, now?: () => Date) =>
          steppedTo(now, () =>
            backfillRenditions(fixture.decoder, fixture.store, fixture.binding, target),
          )
        assert.strictEqual(await run(missingImage), 'interrupted')
        // Repeated polling inside the backoff never re-claims the page.
        assert.strictEqual(await run(image!), null)
        assert.strictEqual(await run(image!, later(5)), null)
        assert.strictEqual(await run(missingImage, later(11)), 'interrupted')
        assert.strictEqual(await run(image!, later(30)), null)
        assert.strictEqual(await run(missingImage, later(75)), 'interrupted')
        // Three attempts used: never claimed again automatically, still served by the full page.
        assert.strictEqual(await run(image!, later(60 * 24)), null)
        assert.deepEqual(
          (await fixture.attempts()).map((row) => [row.attempt, row.outcome]),
          [
            [1, 'interrupted'],
            [2, 'interrupted'],
            [3, 'interrupted'],
          ],
        )
        assert.strictEqual((await fixture.counts()).renditions, 0)
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'an interrupted page is upgraded on its retry once the backoff passes',
    { skip },
    async (t) => {
      const fixture = await retainedFixture()
      try {
        await fixture.upload('Photo', await jpeg(2400, 1600))
        await fixture.forgetRenditions()
        const log = captureLogs(t)
        const runs = backfillRuns()
        const run = (target: string, now?: () => Date) =>
          steppedTo(now, () =>
            backfillRenditions(fixture.decoder, fixture.store, fixture.binding, target, { runs }),
          )
        assert.strictEqual(await run(missingImage), 'interrupted')
        const [interrupted] = log.records
        assert.strictEqual(interrupted?.event, 'rendition_backfill_interrupted')
        assert.strictEqual(typeof interrupted?.preview_id, 'string')
        assert.ok(
          (interrupted?.error as { cause?: unknown }).cause,
          'the render failure is the cause',
        )
        assert.strictEqual(await run(image!, later(11)), 'completed')
        assert.strictEqual((await fixture.counts()).renditions, 3)
        assert.deepEqual(
          log.records.map((record) => record.event),
          ['rendition_backfill_interrupted', 'rendition_backfill_recovered'],
        )
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a held page whose write fails is that page’s failure, and the idle passes before its retry record nothing',
    { skip },
    async (t) => {
      const fixture = await retainedFixture()
      try {
        await fixture.upload('Photo', await jpeg(2400, 1600))
        await fixture.forgetRenditions()
        let refuse = true
        const failing = new Proxy(fixture.store, {
          get: (store, name) => {
            if (name === 'publish' && refuse) {
              return async () => {
                throw new Error('disk full')
              }
            }
            const value: unknown = Reflect.get(store, name, store)
            return typeof value === 'function' ? value.bind(store) : value
          },
        })
        const log = captureLogs(t)
        const runs = backfillRuns()
        const step = (store: BlobStore, now?: () => Date) =>
          steppedTo(now, () =>
            mediaWorkerStep(fixture.decoder, store, fixture.binding, image!, { runs }),
          )
        assert.strictEqual(await step(failing), 'interrupted')
        // The claim waits out its expiry: these passes read cleanly but have recovered nothing.
        assert.strictEqual(await step(fixture.store), 'idle')
        assert.strictEqual(await step(fixture.store), 'idle')
        assert.deepEqual(
          log.records.map((record) => [record.event, typeof record.preview_id]),
          [['rendition_backfill_interrupted', 'string']],
        )
        const error = log.records[0].error as { type: string; cause?: { message?: string } }
        assert.strictEqual(error.type, 'UnexpectedError')
        assert.strictEqual(error.cause?.message, 'disk full')
        refuse = false
        assert.strictEqual(await step(fixture.store, later(3)), 'idle')
        assert.strictEqual(await step(fixture.store, later(15)), 'completed')
        assert.deepEqual(
          log.records.map((record) => record.event),
          ['rendition_backfill_interrupted', 'rendition_backfill_recovered'],
        )
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a claim that fails is the chosen page’s failure, recovered only when that page completes',
    { skip },
    async (t) => {
      const fixture = await retainedFixture()
      try {
        await fixture.upload('Photo', await jpeg(2400, 1600))
        await fixture.forgetRenditions()
        // Armed just before the claim, so only the claim's connection fails.
        let armed = false
        const refusing = new Proxy(fixture.decoder, {
          get: (pool, name) => {
            if (name === 'connect') {
              return async () => {
                if (armed) {
                  armed = false
                  throw new Error('connection refused')
                }
                return pool.connect()
              }
            }
            const value: unknown = Reflect.get(pool, name, pool)
            return typeof value === 'function' ? value.bind(pool) : value
          },
        })
        const log = captureLogs(t)
        const runs = backfillRuns()
        assert.strictEqual(
          await mediaWorkerStep(refusing, fixture.store, fixture.binding, image!, {
            runs,
            beforeClaim: async () => {
              armed = true
            },
          }),
          'interrupted',
        )
        assert.deepEqual(
          log.records.map((record) => [record.event, typeof record.preview_id]),
          [['rendition_backfill_interrupted', 'string']],
        )
        assert.strictEqual(
          await mediaWorkerStep(fixture.decoder, fixture.store, fixture.binding, image!, { runs }),
          'completed',
        )
        assert.deepEqual(
          log.records.map((record) => record.event),
          ['rendition_backfill_interrupted', 'rendition_backfill_recovered'],
        )
      } finally {
        await fixture.dispose()
      }
    },
  )

  test('two concurrent workers never claim one page', { skip }, async () => {
    const fixture = await retainedFixture()
    try {
      await fixture.upload('Photo', await jpeg(2400, 1600))
      await fixture.forgetRenditions()
      const outcomes = await Promise.all([
        backfillRenditions(fixture.decoder, fixture.store, fixture.binding, image!),
        backfillRenditions(fixture.decoder, fixture.store, fixture.binding, image!),
      ])
      assert.deepEqual(outcomes.sort(), ['completed', null].sort())
      assert.deepEqual(await fixture.attempts(), [{ outcome: 'completed', attempt: 1 }])
      assert.strictEqual((await fixture.counts()).renditions, 3)
    } finally {
      await fixture.dispose()
    }
  })

  test(
    'a claim abandoned by a killed worker is recovered and retried; a live claim is left alone',
    { skip },
    async () => {
      const fixture = await retainedFixture()
      try {
        await fixture.upload('Photo', await jpeg(2400, 1600))
        await fixture.forgetRenditions()
        const preview = (
          await fixture.db.pool.query<{ id: string; batch_id: string }>(
            'SELECT id,batch_id FROM media_preview',
          )
        ).rows[0]
        const killed = randomUUID()
        await fixture.db.pool.query(
          `INSERT INTO media_rendition_backfill(id,batch_id,preview_id,attempt,outcome,owner_id,claimed_at)
       VALUES($1,$2,$3,1,'claimed',$4,now())`,
          [randomUUID(), preview.batch_id, preview.id, killed],
        )
        // Still inside its expiry, the claim belongs to a live worker.
        assert.strictEqual(
          await backfillRenditions(fixture.decoder, fixture.store, fixture.binding, image!),
          null,
        )
        // Past expiry it is recovered as interrupted, then retried once its backoff passes.
        assert.strictEqual(
          await steppedTo(later(3), () =>
            backfillRenditions(fixture.decoder, fixture.store, fixture.binding, image!),
          ),
          null,
        )
        assert.deepEqual(await fixture.attempts(), [{ outcome: 'interrupted', attempt: 1 }])
        assert.strictEqual(
          await steppedTo(later(15), () =>
            backfillRenditions(fixture.decoder, fixture.store, fixture.binding, image!),
          ),
          'completed',
        )
        assert.deepEqual(
          (await fixture.attempts()).map((row) => [row.attempt, row.outcome]),
          [
            [1, 'interrupted'],
            [2, 'completed'],
          ],
        )
        // A settled attempt never changes again.
        await expect(
          fixture.db.pool.query(`UPDATE media_rendition_backfill SET outcome='claimed'`),
        ).rejects.toThrow(/media_rendition_backfill_settled/)
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'pages in another workspace are never claimed, recovered or upgraded',
    { skip },
    async () => {
      const fixture = await retainedFixture()
      try {
        await fixture.upload('Photo', await jpeg(2400, 1600))
        await fixture.forgetRenditions()
        const other = { ...fixture.binding, targetContextId: randomUUID() }
        assert.strictEqual(
          await backfillRenditions(fixture.decoder, fixture.store, other, image!),
          null,
        )
        assert.deepEqual(await fixture.attempts(), [])
        const preview = (
          await fixture.db.pool.query<{ id: string; batch_id: string }>(
            'SELECT id,batch_id FROM media_preview',
          )
        ).rows[0]
        await fixture.db.pool.query(
          `INSERT INTO media_rendition_backfill(id,batch_id,preview_id,attempt,outcome,owner_id,claimed_at)
       VALUES($1,$2,$3,1,'claimed',$4,now() - interval '1 hour')`,
          [randomUUID(), preview.batch_id, preview.id, randomUUID()],
        )
        assert.strictEqual(
          await backfillRenditions(fixture.decoder, fixture.store, other, image!),
          null,
        )
        assert.deepEqual(await fixture.attempts(), [{ outcome: 'claimed', attempt: 1 }])
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a corrupt retained page is skipped for good; a transient read failure is retried',
    { skip },
    async (t) => {
      const fixture = await retainedFixture()
      try {
        await fixture.upload('Corrupt', await jpeg(2400, 1600))
        await fixture.upload('Unreadable', await jpeg(1200, 800))
        await fixture.forgetRenditions()
        const pages = (
          await fixture.db.pool.query<{ width: number; digest: string }>(
            `SELECT width, encode(blob_digest,'hex') AS digest FROM media_preview ORDER BY width`,
          )
        ).rows
        const path = (digest: string) => join(fixture.root, 'objects', digest.slice(0, 2), digest)
        const unreadable = pages[0].digest
        const corrupt = pages[1].digest
        await chmod(path(corrupt), 0o600)
        await writeFile(path(corrupt), 'not the retained page')
        await chmod(path(unreadable), 0o000)
        const log = captureLogs(t)
        const runs = backfillRuns()
        const outcomes: (string | null)[] = []
        for (let index = 0; index < 3; index++) {
          outcomes.push(
            await backfillRenditions(fixture.decoder, fixture.store, fixture.binding, image!, {
              runs,
            }),
          )
        }
        assert.deepEqual(outcomes.sort(), ['interrupted', 'skipped_mismatch', null].sort())
        await chmod(path(unreadable), 0o400)
        assert.strictEqual(
          await steppedTo(later(11), () =>
            backfillRenditions(fixture.decoder, fixture.store, fixture.binding, image!, {
              runs,
            }),
          ),
          'completed',
        )
        assert.strictEqual(
          await steppedTo(later(120), () =>
            backfillRenditions(fixture.decoder, fixture.store, fixture.binding, image!, {
              runs,
            }),
          ),
          null,
        )
        // Both failures keep their cause; the corrupt page's skip is not something to recover from.
        const warned = log.records.filter((record) => record.level === 'warn')
        assert.deepEqual(warned.map((record) => record.event).sort(), [
          'rendition_backfill_interrupted',
          'rendition_backfill_skipped',
        ])
        const skippedRecord = warned.find((record) => record.event === 'rendition_backfill_skipped')
        assert.strictEqual((skippedRecord?.error as { type: string }).type, 'BlobCorruptError')
        assert.strictEqual(log.records.at(-1)?.event, 'rendition_backfill_recovered')
        const outcomesByWidth = await fixture.db.pool.query<{ width: number; outcome: string }>(
          `SELECT p.width, a.outcome FROM media_rendition_backfill a JOIN media_preview p ON p.id=a.preview_id
       ORDER BY p.width, a.attempt`,
        )
        assert.deepEqual(
          outcomesByWidth.rows.map((row) => [row.width, row.outcome]),
          [
            [1200, 'interrupted'],
            [1200, 'completed'],
            [2400, 'skipped_mismatch'],
          ],
        )
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a corrupt page whose skip fails to settle is an interruption, not a skip',
    { skip },
    async (t) => {
      const fixture = await retainedFixture()
      try {
        await fixture.upload('Corrupt', await jpeg(2400, 1600))
        await fixture.forgetRenditions()
        const digest = (
          await fixture.db.pool.query<{ digest: string }>(
            `SELECT encode(blob_digest,'hex') AS digest FROM media_preview`,
          )
        ).rows[0].digest
        const file = join(fixture.root, 'objects', digest.slice(0, 2), digest)
        await chmod(file, 0o600)
        await writeFile(file, 'not the retained page')
        // The corrupt read arms the pool, so the skip's settlement is the write that fails.
        let armed = false
        const store = new Proxy(fixture.store, {
          get: (target, name) => {
            const value: unknown = Reflect.get(target, name, target)
            if (name === 'read' && typeof value === 'function') {
              return async (...args: unknown[]) => {
                try {
                  return await (value as (...a: unknown[]) => Promise<Buffer>).apply(target, args)
                } catch (error) {
                  armed = true
                  throw error
                }
              }
            }
            return typeof value === 'function' ? value.bind(target) : value
          },
        })
        const refusing = new Proxy(fixture.decoder, {
          get: (pool, name) => {
            if (name === 'connect') {
              return async () => {
                if (armed) {
                  throw new Error('connection refused')
                }
                return pool.connect()
              }
            }
            const value: unknown = Reflect.get(pool, name, pool)
            return typeof value === 'function' ? value.bind(pool) : value
          },
        })
        const log = captureLogs(t)
        assert.strictEqual(
          await backfillRenditions(refusing, store, fixture.binding, image!, {
            runs: backfillRuns(),
          }),
          'interrupted',
        )
        assert.deepEqual(
          log.records.map((record) => record.event),
          ['rendition_backfill_interrupted'],
        )
        // Both the corrupt read and the refused settlement are kept.
        const error = log.records[0].error as {
          cause: { type: string; errors: { type: string }[] }
        }
        assert.strictEqual(error.cause.type, 'AggregateError')
        assert.deepEqual(
          error.cause.errors.map((failure) => failure.type),
          ['BlobCorruptError', 'Error'],
        )
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a transient read failure whose settlement fails keeps both causes in one record',
    { skip },
    async (t) => {
      const fixture = await retainedFixture()
      try {
        await fixture.upload('Photo', await jpeg(2400, 1600))
        await fixture.forgetRenditions()
        // The failed read arms the pool, so the interruption's settlement is the write that fails.
        let armed = false
        const store = new Proxy(fixture.store, {
          get: (target, name) => {
            if (name === 'read') {
              return async () => {
                armed = true
                throw new Error('storage offline')
              }
            }
            const value: unknown = Reflect.get(target, name, target)
            return typeof value === 'function' ? value.bind(target) : value
          },
        })
        const refusing = new Proxy(fixture.decoder, {
          get: (pool, name) => {
            if (name === 'connect') {
              return async () => {
                if (armed) {
                  throw new Error('connection refused')
                }
                return pool.connect()
              }
            }
            const value: unknown = Reflect.get(pool, name, pool)
            return typeof value === 'function' ? value.bind(pool) : value
          },
        })
        const log = captureLogs(t)
        assert.strictEqual(
          await backfillRenditions(refusing, store, fixture.binding, image!, {
            runs: backfillRuns(),
          }),
          'interrupted',
        )
        assert.deepEqual(
          log.records.map((record) => record.event),
          ['rendition_backfill_interrupted'],
        )
        const error = log.records[0].error as {
          cause: { type: string; errors: { message: string }[] }
        }
        assert.strictEqual(error.cause.type, 'AggregateError')
        assert.deepEqual(
          error.cause.errors.map((failure) => failure.message),
          ['storage offline', 'connection refused'],
        )
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'an admission failure recovers only when admission is granted, not when the decoder is busy',
    { skip },
    async (t) => {
      const fixture = await retainedFixture()
      try {
        await fixture.upload('Photo', await jpeg(2400, 1600))
        await fixture.forgetRenditions()
        const script: ('fail' | 'busy' | 'admit')[] = ['fail', 'busy', 'fail', 'admit']
        const admit = (async (
          admitImage: string,
          kind: 'backfill',
          busy: null,
          action: () => Promise<unknown>,
        ) => {
          const step = script.shift()
          if (step === 'fail') {
            throw new Error('dispatcher unreachable')
          }
          return step === 'busy' ? busy : withDecoderAdmission(admitImage, kind, busy, action)
        }) as unknown as typeof withDecoderAdmission
        const log = captureLogs(t)
        const runs = backfillRuns()
        const outcomes: (string | null)[] = []
        for (let index = 0; index < 4; index++) {
          outcomes.push(
            await backfillRenditions(fixture.decoder, fixture.store, fixture.binding, image!, {
              runs,
              admit,
            }),
          )
        }
        assert.deepEqual(outcomes, ['interrupted', null, 'interrupted', 'completed'])
        assert.deepEqual(
          log.records.map((record) => record.event),
          ['rendition_backfill_admission_failed', 'rendition_backfill_admission_recovered'],
        )
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'the restricted worker can claim and settle but not rewrite attempts',
    { skip },
    async () => {
      const fixture = await retainedFixture()
      try {
        await fixture.upload('Photo', await jpeg(2400, 1600))
        const restricted = fixture.decoder as pg.Pool
        await expect(
          restricted.query('DELETE FROM public.media_rendition_backfill'),
        ).rejects.toMatchObject({
          code: '42501',
        })
        await expect(
          restricted.query('UPDATE public.media_rendition_backfill SET owner_id=owner_id'),
        ).rejects.toMatchObject({ code: '42501' })
      } finally {
        await fixture.dispose()
      }
    },
  )

  test('a worker whose claim was recovered meanwhile publishes nothing', { skip }, async () => {
    const fixture = await retainedFixture()
    let release = () => {}
    let first: Promise<unknown> | undefined
    try {
      await fixture.upload('Photo', await jpeg(2400, 1600))
      await fixture.forgetRenditions()
      let reading!: () => void
      const held = new Promise<void>((done) => (release = done))
      const started = new Promise<void>((done) => (reading = done))
      // The first worker pauses after claiming, while reading the page.
      const paused = new Proxy(fixture.store, {
        get(target, property) {
          if (property === 'read') {
            return async (digest: string) => {
              reading()
              await held
              return target.read(digest)
            }
          }
          const value = Reflect.get(target, property, target)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
      first = backfillRenditions(fixture.decoder, paused, fixture.binding, image!)
      const waiting = new AbortController()
      try {
        // The first worker settling before it reads, or failing, ends the wait at once.
        await Promise.race([
          started,
          first.then(() => {
            throw new Error('the first worker finished before reading the page')
          }),
          delay(30_000, undefined, { signal: waiting.signal }).then(() => {
            throw new Error('the first worker never read the page')
          }),
        ])
      } finally {
        waiting.abort()
      }
      // A second worker, past the claim's expiry, recovers it as abandoned.
      assert.strictEqual(
        await steppedTo(later(3), () =>
          backfillRenditions(fixture.decoder, fixture.store, fixture.binding, image!),
        ),
        null,
      )
      release()
      assert.strictEqual(await first, 'interrupted')
      assert.strictEqual((await fixture.counts()).renditions, 0)
      assert.deepEqual(await fixture.attempts(), [{ outcome: 'interrupted', attempt: 1 }])
    } finally {
      // A failed assertion must not leave the first worker paused on its claim.
      release()
      await first?.catch(() => undefined)
      await fixture.dispose()
    }
  })

  function twoPagePdf() {
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1200 800] /Resources << >> /Contents 4 0 R >>',
      '<< /Length 25 >>\nstream\n0 0 1 rg 0 0 600 800 re f\nendstream',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 1000 700] /Resources << >> /Contents 6 0 R >>',
      '<< /Length 25 >>\nstream\n1 0 0 rg 0 0 500 700 re f\nendstream',
    ]
    let bytes = '%PDF-1.4\n'
    const offsets: number[] = []
    for (const [index, object] of objects.entries()) {
      offsets.push(Buffer.byteLength(bytes))
      bytes += `${index + 1} 0 obj\n${object}\nendobj\n`
    }
    const xref = Buffer.byteLength(bytes)
    bytes += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
    for (const offset of offsets) {
      bytes += `${String(offset).padStart(10, '0')} 00000 n \n`
    }
    bytes += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
    return Buffer.from(bytes)
  }

  test(
    'an interrupted multi-page document keeps its finished pages and falls back on the rest',
    { skip },
    async () => {
      const fixture = await retainedFixture()
      try {
        await fixture.upload('Document', twoPagePdf())
        await fixture.forgetRenditions()
        assert.strictEqual(
          await backfillRenditions(fixture.decoder, fixture.store, fixture.binding, image!),
          'completed',
        )
        assert.strictEqual(
          await backfillRenditions(fixture.decoder, fixture.store, fixture.binding, missingImage),
          'interrupted',
        )
        const pages = await fixture.db.pool.query<{ page: number; renditions: number }>(
          `SELECT p.page, (SELECT count(*)::int FROM media_preview_rendition r WHERE r.preview_id=p.id) AS renditions
       FROM media_preview p ORDER BY p.page`,
        )
        // One page is finished with both its sizes; the other has none and falls back to its page.
        assert.deepEqual(pages.rows.map((row) => row.renditions).sort(), [0, 2])
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a worker holding a stale candidate list claims nothing after another settles the page',
    { skip },
    async () => {
      for (const [label, other] of [
        ['completed', image!],
        ['interrupted', missingImage],
      ] as const) {
        const fixture = await retainedFixture()
        try {
          await fixture.upload('Photo', await jpeg(2400, 1600))
          await fixture.forgetRenditions()
          let release!: () => void
          let selected!: () => void
          const gate = new Promise<void>((done) => (release = done))
          const picked = new Promise<void>((done) => (selected = done))
          // The stale worker selects the page, then waits before claiming it.
          const stale = backfillRenditions(
            fixture.decoder,
            fixture.store,
            fixture.binding,
            image!,
            {
              beforeClaim: async () => {
                selected()
                await gate
              },
            },
          )
          await picked
          assert.strictEqual(
            await backfillRenditions(fixture.decoder, fixture.store, fixture.binding, other),
            label,
          )
          release()
          assert.strictEqual(await stale, null, `stale worker after ${label}`)
          assert.strictEqual((await fixture.attempts()).length, 1, `one attempt after ${label}`)
        } finally {
          await fixture.dispose()
        }
      }
    },
  )

  test(
    'a retained page whose recorded dimensions disagree with its bytes is skipped for good',
    { skip },
    async () => {
      const fixture = await retainedFixture()
      try {
        await fixture.upload('Photo', await jpeg(2400, 1600))
        await fixture.forgetRenditions()
        // Record a width the stored PNG does not have.
        const client = await fixture.db.pool.connect()
        try {
          await client.query('BEGIN')
          await client.query('ALTER TABLE media_preview DISABLE TRIGGER media_preview_immutable')
          await client.query('UPDATE media_preview SET width = width - 1')
          await client.query('ALTER TABLE media_preview ENABLE TRIGGER media_preview_immutable')
          await client.query('COMMIT')
        } finally {
          client.release()
        }
        assert.strictEqual(
          await backfillRenditions(fixture.decoder, fixture.store, fixture.binding, image!),
          'skipped_mismatch',
        )
        assert.strictEqual(
          await steppedTo(later(120), () =>
            backfillRenditions(fixture.decoder, fixture.store, fixture.binding, image!),
          ),
          null,
        )
        assert.deepEqual(await fixture.attempts(), [{ outcome: 'skipped_mismatch', attempt: 1 }])
        assert.strictEqual((await fixture.counts()).renditions, 0)
      } finally {
        await fixture.dispose()
      }
    },
  )

  test(
    'a derived documentary crop is backfilled from its own retained page',
    { skip },
    async () => {
      const { editMedia } = await import('#/media/edit.service.ts')
      const fixture = await retainedFixture()
      try {
        await fixture.upload('Photo', await jpeg(2400, 1600))
        const snapshot = await fixture.repository.snapshot(fixture.batch.id)
        const version = snapshot.evidence[0].versions[0]
        await editMedia(fixture.db.pool, fixture.binding, fixture.batch.id, randomUUID(), {
          expected_revision: snapshot.revision,
          change: {
            kind: 'derive',
            evidence_id: snapshot.evidence[0].id,
            recipe: {
              version: 'documentary-rotated-region/1',
              source_version_id: version.id,
              source_digest: version.digest,
              page: 1,
              source_width: 2400,
              source_height: 1600,
              center_x_micro: '850000000',
              center_y_micro: '600000000',
              width_micro: '1500000000',
              height_micro: '1000000000',
              rotation_millidegrees: 0,
              output_width: 1500,
              output_height: 1000,
              aspect_ratio: null,
            },
          },
        })
        await decodeQueuedMedia(fixture.decoder, fixture.store, fixture.binding, image!)
        await fixture.forgetRenditions()
        assert.strictEqual(
          await backfillRenditions(fixture.decoder, fixture.store, fixture.binding, image!),
          'completed',
        )
        assert.strictEqual(
          await backfillRenditions(fixture.decoder, fixture.store, fixture.binding, image!),
          'completed',
        )
        assert.strictEqual(
          await backfillRenditions(fixture.decoder, fixture.store, fixture.binding, image!),
          null,
        )
        const sized = await fixture.db.pool.query<{
          kind: string
          size: string
          width: number
          height: number
        }>(
          `SELECT v.kind, r.size, r.width, r.height FROM media_preview_rendition r
       JOIN media_preview p ON p.id = r.preview_id JOIN media_version v ON v.id = p.version_id
       WHERE v.kind = 'derived' ORDER BY r.width`,
        )
        // Sized from the 1500 × 1000 crop, not the 2400 × 1600 source.
        assert.deepEqual(
          sized.rows.map((row) => [row.size, row.width, row.height]),
          [
            ['thumb', 320, 213],
            ['card', 960, 640],
          ],
        )
      } finally {
        await fixture.dispose()
      }
    },
  )
})
