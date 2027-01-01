import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, afterAll, beforeAll, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import sharp from 'sharp'
import { validate, type CaptureSnapshotDto } from '@invimport/contracts'
import { blobReferenced } from './blobs/blob-reference.service.ts'
import type { BlobStore } from './blobs/blob-store.service.ts'
import { database, transaction } from '#/db/database.ts'
import { decodeQueuedMedia } from '#test/support/media-decode.ts'
import { mediaWorld, type MediaRoleRequest } from '#test/support/media-world.ts'
import { poolUse } from '#test/support/pool-use.ts'
import {
  IN_PROCESS_DECODER_IMAGE,
  installInProcessDispatcher,
} from '#test/support/stand-in-dispatcher.ts'

useSystemClock()

describe('media-renditions', () => {
  const image = IN_PROCESS_DECODER_IMAGE
  const decoderRole: MediaRoleRequest = {
    purpose: 'decoder',
    connectionLimit: 2,
    before: ['projection', 'capture-read'],
  }

  let dispatcher: Awaited<ReturnType<typeof installInProcessDispatcher>> | undefined
  beforeAll(async () => {
    dispatcher = await installInProcessDispatcher(image)
  })
  afterAll(() => dispatcher?.restore())

  test('the preview route serves each size privately, revalidates by digest and falls back to the page', async () => {
    const { createServer } = await import('#/api/server.ts')
    const { registerCapture } = await import('#/capture/routes.ts')
    const { registerMediaRoutes } = await import('#/media/routes.ts')
    const world = await mediaWorld({
      directoryPrefix: 'intake-renditions-http-',
      roles: [
        { purpose: 'api', connectionLimit: 2, after: ['foundation', 'capture'] },
        decoderRole,
      ],
    })
    const { store, identity, binding } = world
    const api = world.role(0)
    const decoderLogin = world.role(1)
    const runtime = database(api.url)
    const decoder = database(decoderLogin.url)
    const apps: { close: () => Promise<unknown> }[] = []
    async function serve(context: string) {
      const config = {
        origin: 'http://127.0.0.1:1',
        actorId: identity.actor,
        targetId: identity.target,
        targetContextId: context,
        credentialRef: 'owned_media_fixture',
        apiKey: 'fake-only',
      }
      const app = createServer(config, { mediaEnabled: true })
      registerCapture(app, runtime.pool, config)
      registerMediaRoutes(app, runtime.pool, config, store)
      config.origin = await app.listen({ host: '127.0.0.1', port: 0 })
      apps.push(app)
      return config.origin
    }
    try {
      const repository = world.media
      const capture = world.capture
      const batch = (await capture.create(randomUUID(), {
        title: 'Sized',
        note: '',
      })) as CaptureSnapshotDto
      const other = (await capture.create(randomUUID(), {
        title: 'Other',
        note: '',
      })) as CaptureSnapshotDto
      const photo = await sharp({
        create: { width: 2400, height: 1600, channels: 3, background: '#406080' },
      })
        .jpeg()
        .toBuffer()
      const small = await sharp({
        create: { width: 300, height: 200, channels: 3, background: '#ffffff' },
      })
        .png()
        .toBuffer()
      await repository.upload(batch.id, randomUUID(), '1', 'Photo', photo)
      await repository.upload(batch.id, randomUUID(), '2', 'Small', small)
      await decodeQueuedMedia(decoder.pool, store, binding, image)
      await decodeQueuedMedia(decoder.pool, store, binding, image)
      const snapshot = await repository.snapshot(batch.id)
      // JSON responses keep their shape: the snapshot still validates against the strict schema.
      validate('MediaSnapshot', snapshot)
      const pageOf = (label: string) =>
        snapshot.evidence.find((item) => item.label === label)!.versions[0].pages[0]
      const large = pageOf('Photo')
      const tiny = pageOf('Small')
      const origin = await serve(identity.context)
      const url = (batchId: string, previewId: string, size?: string) =>
        `${origin}/api/v1/batches/${batchId}/media/previews/${previewId}${size ? `?size=${size}` : ''}`

      for (const [size, width] of [
        ['thumb', 320],
        ['card', 960],
        ['view', 2048],
      ] as const) {
        const response = await fetch(url(batch.id, large.preview_id, size))
        assert.strictEqual(response.status, 200)
        assert.strictEqual(response.headers.get('content-type'), 'image/webp')
        assert.strictEqual(response.headers.get('cache-control'), 'private, no-cache')
        const bytes = Buffer.from(await response.arrayBuffer())
        assert.strictEqual((await sharp(bytes).metadata()).width, width)
        assert.match(response.headers.get('etag')!, /^"[a-f0-9]{64}"$/)
      }
      // A page shows many images at once, so each checks the batch's scope without reading it all.
      const shown = await poolUse(runtime.pool, async () => {
        assert.strictEqual((await fetch(url(batch.id, large.preview_id, 'thumb'))).status, 200)
      })
      assert.isFalse(shown.sent.some((statement) => statement.includes('capture_selection')))
      assert.isAtMost(shown.sent.length, 8)
      // Contents the image doesn't use can't stop it being served; reading the batch still refuses.
      const notices = (value: string | null) =>
        transaction(world.db.pool, async (client) => {
          // A guard keeps the column as it was created.
          await client.query('SET LOCAL session_replication_role = replica')
          await client.query('UPDATE capture_batch SET creation_notices=$2::jsonb WHERE id=$1', [
            batch.id,
            value,
          ])
        })
      await notices('[{"field":"unknown"}]')
      assert.strictEqual((await fetch(url(batch.id, large.preview_id, 'thumb'))).status, 200)
      await expect(world.capture.read(batch.id)).rejects.toThrow()
      await notices(null)
      const full = await fetch(url(batch.id, large.preview_id))
      const fullEtag = (response: Response) => response.headers.get('etag')!
      assert.strictEqual(full.headers.get('content-type'), 'image/png')
      assert.strictEqual(
        (await sharp(Buffer.from(await full.arrayBuffer())).metadata()).width,
        2400,
      )
      assert.strictEqual(
        (await fetch(url(batch.id, large.preview_id, 'full'))).headers.get('etag'),
        full.headers.get('etag'),
      )

      // A size the page has no rendition for is the full page, still revalidated.
      const fallback = await fetch(url(batch.id, tiny.preview_id, 'card'))
      assert.strictEqual(fallback.headers.get('content-type'), 'image/png')
      assert.strictEqual(fallback.headers.get('cache-control'), 'private, no-cache')
      assert.strictEqual(
        (await sharp(Buffer.from(await fallback.arrayBuffer())).metadata()).width,
        300,
      )

      for (const header of [`W/${fullEtag(full)}`, `"other", ${fullEtag(full)}`, '*']) {
        const conditional = await fetch(url(batch.id, large.preview_id), {
          headers: { 'if-none-match': header },
        })
        assert.strictEqual(conditional.status, 304)
      }

      // A repeat with the validator is authorized again, then answered 304 without bytes.
      const thumb = await fetch(url(batch.id, large.preview_id, 'thumb'))
      const etag = thumb.headers.get('etag')!
      const unchanged = await fetch(url(batch.id, large.preview_id, 'thumb'), {
        headers: { 'if-none-match': etag },
      })
      assert.strictEqual(unchanged.status, 304)
      assert.strictEqual((await unchanged.arrayBuffer()).byteLength, 0)

      assert.strictEqual((await fetch(url(batch.id, large.preview_id, 'huge'))).status, 400)
      assert.strictEqual((await fetch(url(other.id, large.preview_id, 'thumb'))).status, 404)
      // The same URL and validator under another target context never reach the cached bytes.
      const foreign = await serve(randomUUID())
      const elsewhere = await fetch(
        `${foreign}/api/v1/batches/${batch.id}/media/previews/${large.preview_id}?size=thumb`,
        { headers: { 'if-none-match': etag } },
      )
      assert.notStrictEqual(elsewhere.status, 200)
      assert.notStrictEqual(elsewhere.status, 304)
    } finally {
      for (const app of apps) {
        await app.close()
      }
      await runtime.pool.end()
      await decoder.pool.end()
      await world.close()
    }
  })

  test('a failure part-way through rendition publication commits no page, rendition or result', async () => {
    const world = await mediaWorld({
      directoryPrefix: 'intake-renditions-rollback-',
      roles: [decoderRole],
    })
    const { db, store, binding } = world
    const decoder = database(world.role(0).url)
    try {
      const batch = (await world.capture.create(randomUUID(), {
        title: 'Rollback',
        note: '',
      })) as CaptureSnapshotDto
      const photo = await sharp({
        create: { width: 2400, height: 1600, channels: 3, background: '#406080' },
      })
        .jpeg()
        .toBuffer()
      await world.media.upload(batch.id, randomUUID(), '1', 'Photo', photo)
      // The page and its first rendition are published; the second rendition fails.
      const published: string[] = []
      const failing = new Proxy(store, {
        get(target, property) {
          if (property === 'publish') {
            return async (...args: Parameters<BlobStore['publish']>) => {
              if (published.length === 2) {
                throw new Error('injected_publication_failure')
              }
              const blob = await target.publish(...args)
              published.push(blob.digest)
              return blob
            }
          }
          const value = Reflect.get(target, property, target)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
      await expect(decodeQueuedMedia(decoder.pool, failing, binding, image)).rejects.toThrow(
        /injected_publication_failure/,
      )
      const counts = await db.pool.query<{
        results: number
        previews: number
        renditions: number
      }>(
        `SELECT (SELECT count(*)::int FROM media_decode_result) AS results,
              (SELECT count(*)::int FROM media_preview) AS previews,
              (SELECT count(*)::int FROM media_preview_rendition) AS renditions`,
      )
      assert.deepEqual(counts.rows[0], { results: 0, previews: 0, renditions: 0 })
      assert.strictEqual(published.length, 2)
      const client = await db.pool.connect()
      try {
        for (const digest of published) {
          // Written bytes are unreferenced orphans for the collector, never half-published rows.
          assert.strictEqual(await blobReferenced(client, digest), false)
        }
      } finally {
        client.release()
      }
    } finally {
      await decoder.pool.end()
      await world.close()
    }
  })

  test('observation crops are served per size, revalidated, and refused under a stale region revision', async () => {
    const { createServer } = await import('#/api/server.ts')
    const { registerCapture } = await import('#/capture/routes.ts')
    const { registerMediaRoutes } = await import('#/media/routes.ts')
    const { observationCropRevision } = await import('@invimport/contracts/media')
    const world = await mediaWorld({
      directoryPrefix: 'intake-crops-http-',
      roles: [
        { purpose: 'api', connectionLimit: 2, after: ['foundation', 'capture'] },
        decoderRole,
      ],
    })
    const { db, root, store, identity, binding } = world
    const runtime = database(world.role(0).url)
    const decoder = database(world.role(1).url)
    const config = {
      origin: 'http://127.0.0.1:1',
      actorId: identity.actor,
      targetId: identity.target,
      targetContextId: identity.context,
      credentialRef: 'owned_media_fixture',
      apiKey: 'fake-only',
    }
    const app = createServer(config, { mediaEnabled: true })
    registerCapture(app, runtime.pool, config)
    registerMediaRoutes(app, runtime.pool, config, store, join(root, 'crop-cache'))
    try {
      const batch = (await world.capture.create(randomUUID(), {
        title: 'Crops',
        note: '',
      })) as CaptureSnapshotDto
      const photo = await sharp({
        create: { width: 4000, height: 3000, channels: 3, background: '#406080' },
      })
        .jpeg()
        .toBuffer()
      const repository = world.media
      await repository.upload(batch.id, randomUUID(), '1', 'Photo', photo)
      await decodeQueuedMedia(decoder.pool, store, binding, image)
      const version = (await repository.snapshot(batch.id)).evidence[0].versions[0]
      const region = {
        kind: 'pixels',
        x: 100,
        y: 200,
        width: 1800,
        height: 1200,
        source_width: 4000,
        source_height: 3000,
      }
      const observation = randomUUID()
      await db.pool.query(
        `INSERT INTO capture_evidence_observation(id,batch_id,evidence_version_id,page,region,readings,origin,revision)
       VALUES($1,$2,$3,1,$4,'{"markings":["R1"]}','operator',1)`,
        [observation, batch.id, version.id, JSON.stringify(region)],
      )
      config.origin = await app.listen({ host: '127.0.0.1', port: 0 })
      const url = (query: string) =>
        `${config.origin}/api/v1/batches/${batch.id}/media/observations/${observation}/crop${query}`
      const rev = observationCropRevision(version.id, 1, region)

      const thumb = await fetch(url(`?size=thumb&rev=${rev}`))
      assert.strictEqual(thumb.status, 200)
      assert.strictEqual(thumb.headers.get('content-type'), 'image/webp')
      assert.strictEqual(thumb.headers.get('cache-control'), 'private, no-cache')
      const thumbMeta = await sharp(Buffer.from(await thumb.arrayBuffer())).metadata()
      assert.deepEqual([thumbMeta.width, thumbMeta.height], [320, 213])
      const full = await fetch(url(''))
      assert.strictEqual(full.headers.get('content-type'), 'image/png')
      assert.strictEqual(
        (await sharp(Buffer.from(await full.arrayBuffer())).metadata()).width,
        1800,
      )

      const etag = thumb.headers.get('etag')!
      assert.strictEqual(
        (
          await fetch(url(`?size=thumb&rev=${rev}`), {
            headers: { 'if-none-match': `W/${etag}` },
          })
        ).status,
        304,
      )
      assert.strictEqual((await fetch(url('?size=huge'))).status, 400)
      assert.strictEqual((await fetch(url('?rev=not-a-revision'))).status, 400)
      assert.strictEqual(
        (
          await fetch(
            url(`?size=thumb&rev=${observationCropRevision(version.id, 1, { ...region, x: 1 })}`),
          )
        ).status,
        409,
      )

      // An edited region has a new revision and new bytes; the old revision is refused.
      const moved = { ...region, x: 2000, width: 1000, height: 1000 }
      await db.pool.query('UPDATE capture_evidence_observation SET region=$2 WHERE id=$1', [
        observation,
        JSON.stringify(moved),
      ])
      assert.strictEqual((await fetch(url(`?size=thumb&rev=${rev}`))).status, 409)
      const edited = await fetch(
        url(`?size=thumb&rev=${observationCropRevision(version.id, 1, moved)}`),
      )
      assert.strictEqual(edited.status, 200)
      assert.notStrictEqual(edited.headers.get('etag'), etag)
      const editedMeta = await sharp(Buffer.from(await edited.arrayBuffer())).metadata()
      assert.deepEqual([editedMeta.width, editedMeta.height], [320, 320])
    } finally {
      await app.close()
      await runtime.pool.end()
      await decoder.pool.end()
      await world.close()
    }
  })
})
