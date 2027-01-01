import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { utimes } from 'node:fs/promises'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import pg from 'pg'
import sharp from 'sharp'
import { validate, type CaptureSnapshotDto } from '@invimport/contracts'
import { blobReferenced } from './blobs/blob-reference.service.ts'
import { database } from '#/db/database.ts'
import { parseDecoderOutput, parseRenditionOutput } from '#/media/decoder-output.ts'
import { renderIsolated } from '#/media/decoder-runner.ts'
import { decodeQueuedMedia } from '#test/support/media-decode.ts'
import { mediaWorld, type MediaRoleRequest } from '#test/support/media-world.ts'
import { inProcessDecodePacket } from '#test/support/stand-in-dispatcher.ts'

useSystemClock()

describe('media-renditions', () => {
  const run = promisify(execFile)
  const image = process.env.INTAKE_MEDIA_DECODER_IMAGE
  const decoderRole: MediaRoleRequest = {
    purpose: 'decoder',
    connectionLimit: 2,
    before: ['projection', 'capture-read'],
  }

  test(
    'a decode commits renditions with its page, immutably, readable by every preview reader',
    { skip: !image /* 'Explicit decoder image needed for PG/decoder boundary' */ },
    async () => {
      const world = await mediaWorld({
        directoryPrefix: 'intake-renditions-pg-',
        roles: [
          decoderRole,
          { purpose: 'api', connectionLimit: 2 },
          { purpose: 'processing', connectionLimit: 2 },
          { purpose: 'processing-reader', connectionLimit: 2 },
          { purpose: 'gc', connectionLimit: 2 },
        ],
      })
      const { db, root, store, binding } = world
      const roles = {
        decoder: world.role(0),
        api: world.role(1),
        processing: world.role(2),
        reader: world.role(3),
        gc: world.role(4),
      }
      const pools = Object.fromEntries(
        Object.entries(roles).map(([key, value]) => [
          key,
          new pg.Pool({ connectionString: value.url, max: 1 }),
        ]),
      ) as Record<keyof typeof roles, pg.Pool>
      const decoder = database(roles.decoder.url)
      try {
        const batch = (await world.capture.create(randomUUID(), {
          title: 'Renditions',
          note: '',
        })) as CaptureSnapshotDto
        validate('CaptureSnapshot', batch)
        const photo = await sharp({
          create: { width: 2400, height: 1600, channels: 3, background: '#406080' },
        })
          .jpeg()
          .toBuffer()
        const repository = world.media
        await repository.upload(batch.id, randomUUID(), '1', 'Photo', photo)
        await decodeQueuedMedia(decoder.pool, store, binding, image!)

        const rows = await db.pool.query<{
          preview_id: string
          size: string
          width: number
          height: number
          digest: string
        }>(
          `SELECT r.preview_id,r.size,r.width,r.height,encode(r.blob_digest,'hex') AS digest
         FROM media_preview_rendition r JOIN media_preview p ON p.id=r.preview_id
         ORDER BY r.width`,
        )
        assert.deepEqual(
          rows.rows.map((row) => [row.size, row.width, row.height]),
          [
            ['thumb', 320, 213],
            ['card', 960, 640],
            ['view', 2048, 1365],
          ],
        )

        // Boundary agreement: the in-process decoder stand-in produces the same decode and
        // retained-rendition outcomes as the real decoder container on the same photo.
        const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
        const inProcessDecoded = parseDecoderOutput(
          await inProcessDecodePacket(
            Buffer.concat([
              Buffer.from(
                JSON.stringify({ version: 'media-decode/1', digest: sha256(photo), recipe: null }) +
                  '\n',
              ),
              photo,
            ]),
          ),
        )
        const previewRow = (
          await db.pool.query<{ width: number; height: number }>(
            'SELECT width, height FROM media_preview ORDER BY page LIMIT 1',
          )
        ).rows[0]
        assert.strictEqual(inProcessDecoded.state, 'ready')
        assert.deepEqual(
          [inProcessDecoded.pages[0].width, inProcessDecoded.pages[0].height],
          [previewRow.width, previewRow.height],
        )
        assert.deepEqual(
          inProcessDecoded.pages[0].renditions.map((r) => [r.size, r.width, r.height]),
          rows.rows.map((row) => [row.size, row.width, row.height]),
        )
        const pageBytes = inProcessDecoded.pages[0].bytes
        const renditionInput = {
          version: 'media-renditions/1' as const,
          digest: sha256(pageBytes),
          width: previewRow.width,
          height: previewRow.height,
          bytes: pageBytes,
        }
        const [containerRenditions, inProcessRenditions] = await Promise.all([
          renderIsolated(image!, renditionInput),
          inProcessDecodePacket(
            Buffer.concat([
              Buffer.from(
                JSON.stringify({
                  version: renditionInput.version,
                  digest: renditionInput.digest,
                  width: renditionInput.width,
                  height: renditionInput.height,
                }) + '\n',
              ),
              pageBytes,
            ]),
          ).then((output) =>
            parseRenditionOutput(output, { width: previewRow.width, height: previewRow.height }),
          ),
        ])
        assert.strictEqual(containerRenditions.state, 'ready')
        assert.strictEqual(inProcessRenditions.state, 'ready')
        assert.deepEqual(
          inProcessRenditions.renditions.map((r) => [r.size, r.width, r.height]),
          containerRenditions.renditions.map((r) => [r.size, r.width, r.height]),
        )
        const mismatchedInput = { ...renditionInput, width: previewRow.width + 1 }
        const [containerMismatch, inProcessMismatch] = await Promise.all([
          renderIsolated(image!, mismatchedInput),
          inProcessDecodePacket(
            Buffer.concat([
              Buffer.from(
                JSON.stringify({
                  version: mismatchedInput.version,
                  digest: mismatchedInput.digest,
                  width: mismatchedInput.width,
                  height: mismatchedInput.height,
                }) + '\n',
              ),
              pageBytes,
            ]),
          ).then((output) =>
            parseRenditionOutput(output, {
              width: mismatchedInput.width,
              height: mismatchedInput.height,
            }),
          ),
        ])
        assert.strictEqual(containerMismatch.state, 'malformed')
        assert.strictEqual(inProcessMismatch.state, 'malformed')
        assert.deepEqual(inProcessMismatch.renditions, containerMismatch.renditions)

        const snapshot = await repository.snapshot(batch.id)
        assert.ok(
          rows.rows.every(
            (row) => row.preview_id === snapshot.evidence[0].versions[0].pages[0].preview_id,
          ),
        )
        for (const row of rows.rows) {
          const metadata = await sharp(await store.read(row.digest)).metadata()
          assert.deepEqual([metadata.format, metadata.width], ['webp', row.width])
          const client = await db.pool.connect()
          try {
            assert.strictEqual(await blobReferenced(client, row.digest), true)
          } finally {
            client.release()
          }
        }

        // Every role that reads media_preview can read its renditions; none can change them.
        for (const pool of Object.values(pools)) {
          const count = await pool.query(
            'SELECT count(*)::int AS count FROM public.media_preview_rendition',
          )
          assert.strictEqual(count.rows[0].count, 3)
          await expect(
            pool.query('UPDATE public.media_preview_rendition SET width=width'),
          ).rejects.toMatchObject({
            code: '42501',
          })
          await expect(
            pool.query('DELETE FROM public.media_preview_rendition'),
          ).rejects.toMatchObject({
            code: '42501',
          })
        }
        // The owner is refused too: renditions are immutable.
        await expect(
          db.pool.query('UPDATE media_preview_rendition SET width=width'),
        ).rejects.toThrow()
        await expect(db.pool.query('DELETE FROM media_preview_rendition')).rejects.toThrow()

        // The SELECT-only collector keeps an aged rendition blob because a committed row references it.
        const aged = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000)
        const cutoff = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString()
        const digest = rows.rows[0].digest
        await utimes(join(root, 'objects', digest.slice(0, 2), digest), aged, aged)
        const result = await run(process.execPath, ['--import', 'tsx', 'src/media/gc-main.ts'], {
          cwd: new URL('../../', import.meta.url),
          timeout: 5000,
          maxBuffer: 8192,
          env: {
            PATH: process.env.PATH,
            INTAKE_DATABASE_URL: roles.gc.url,
            INTAKE_BLOB_ROOT: root,
            INTAKE_MEDIA_GC_DIGEST: digest,
            INTAKE_MEDIA_GC_BEFORE: cutoff,
          },
        })
        assert.deepEqual(JSON.parse(result.stdout), { digest, cutoff, collected: false })
        assert.ok((await store.read(digest)).length > 0)
      } finally {
        await decoder.pool.end()
        for (const pool of Object.values(pools)) {
          await pool.end()
        }
        await world.close()
      }
    },
  )
})
