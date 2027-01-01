import type { MediaLitViewRecipeDto } from '@invimport/contracts'
import type { Route } from '@invimport/test-kit/fake-pool'
import { testId } from '@invimport/contracts/testing'
import { PDF_EXTRACT_TOOLCHAIN } from '@invimport/contracts/media'
import { sha256Hex, type TestHooks } from '@invimport/test-kit'
import { assert, describe, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { decodedPage, decoderReply, extractedPage, fakePng } from '#test/support/decoder-images.ts'
import {
  fakeBlobStore,
  fakeMediaBatch,
  FAKE_BATCH,
  FAKE_BINDING,
  photoIds,
} from '#test/support/fake-media-batch.ts'
import { captureLogs } from '#test/support/logs.ts'
import { croppedFrom, originalVersion } from '#test/support/media-inputs.ts'
import { DECODER_IMAGE, packetHeader, scriptedDecoder } from '#test/support/scripted-decoder.ts'
import { canonicalMedia } from './canonical.ts'
import { sha256 } from '#/digest.ts'
import { DecoderDispatcherBusyError, reserveDispatcher } from './dispatcher-client.ts'
import { processMediaCommand, runMediaCommand } from './worker.service.ts'

useSystemClock()

const COMMAND = testId('8', 1)
const UPLOAD = fakePng(1000, 500)
const { evidence, original } = photoIds(1)
const crop = croppedFrom(
  { ...originalVersion(1), versionId: original, digest: sha256Hex(UPLOAD) },
  2,
)
/** A 50 pixel square of the upload. */
const cropRecipe = {
  ...(crop.recipe as MediaLitViewRecipeDto),
  page_width: 1000,
  page_height: 500,
}
const recipe = Buffer.from(canonicalMedia(cropRecipe))

interface Waiting {
  /** Set for a crop: the version it will make. */
  derivation?: string | null
  recipe?: Buffer | null
  deferred?: boolean
  /** Whether another worker took the command between its read and its claim. */
  overtaken?: boolean
  read?: () => Promise<Buffer>
  upload?: Buffer
}

/** A batch with one command waiting, unless there is none. */
function worker(waiting: Waiting | null = {}) {
  const upload = waiting?.upload ?? UPLOAD
  const blobs = fakeBlobStore(waiting?.read ?? (() => upload))
  const taken = () => (waiting?.overtaken ? [] : [[COMMAND]])
  const derived = waiting?.recipe
  const routes: Route[] = [
    {
      match: /from "media_decode_command" inner join/,
      reply: () =>
        waiting
          ? [
              [
                COMMAND,
                FAKE_BATCH,
                original,
                waiting.derivation ?? null,
                evidence,
                Buffer.from(sha256Hex(upload), 'hex'),
                FAKE_BINDING.actorId,
                derived ?? null,
                derived ? sha256(derived) : null,
                waiting.deferred ? COMMAND : null,
              ],
            ]
          : [],
    },
    { match: 'insert into "media_decode_claim"', reply: taken },
    { match: 'delete from "media_decode_deferral"', reply: taken },
    blobs.sizes,
  ]
  const db = fakeMediaBatch({ routes })
  const { store, published } = blobs
  return {
    ...db,
    published,
    run: () => runMediaCommand(db.pool, store, db.binding, DECODER_IMAGE, {}),
    store,
  }
}
const decoding = (t: TestHooks, reply = decodedPage(1000, 500)) => scriptedDecoder(t, () => reply)

describe('worker.service', () => {
  test('a decoded upload publishes its page with every rendition', async (t) => {
    await decoding(t)
    const { run, written } = worker()

    assert.strictEqual(await run(), 'decoded')

    assert.deepInclude(written('media_decode_result')[0], { command_id: COMMAND, state: 'ready' })
    const [page] = written('media_preview')
    assert.deepInclude(page, { version_id: original, page: 1, width: 1000, height: 500 })
    assert.deepEqual(
      written('media_preview_rendition').map((row) => [row.preview_id, row.size]),
      [
        [page!.id, 'thumb'],
        [page!.id, 'card'],
      ],
    )
    assert.lengthOf(written('media_version'), 0)
    assert.strictEqual(written('ui_event')[0]!.kind, 'media_prepared')
  })

  test('a decoded crop becomes a version of its own', async (t) => {
    const { packets } = await decoding(t, decodedPage(50, 50))
    const { run, written } = worker({ derivation: crop.versionId, recipe })

    await run()

    assert.deepEqual(packetHeader(packets[0]!).recipe, cropRecipe)
    assert.deepInclude(written('media_version')[0], {
      id: crop.versionId,
      evidence_id: evidence,
      kind: 'derived',
      source_version_id: original,
      blob_digest: Buffer.from(sha256Hex(fakePng(50, 50)), 'hex'),
    })
    assert.strictEqual(written('media_preview')[0]!.version_id, crop.versionId)
  })

  describe('page extracts', () => {
    const PDF = Buffer.from('%PDF-1.7 three pages')
    const CUT = Buffer.from('%PDF-1.7 one page')
    const pages = Buffer.from(
      canonicalMedia({
        version: 'pdf-page-extract/1',
        source_version_id: original,
        source_digest: sha256Hex(PDF),
        first_page: 2,
        last_page: 2,
      }),
    )
    const waiting = { derivation: crop.versionId, recipe: pages, upload: PDF }

    test('a cut becomes a PDF version of its own, with its page rendered', async (t) => {
      const { packets } = await decoding(t, extractedPage(CUT, 100, 50))
      const { run, written, published } = worker(waiting)

      await run()

      const { version, first_page, last_page } = packetHeader(packets[0]!) as Record<
        string,
        unknown
      >
      assert.deepEqual([version, first_page, last_page], ['media-extract/1', 2, 2])
      assert.deepInclude(written('media_version')[0], {
        id: crop.versionId,
        kind: 'derived',
        media_type: 'application/pdf',
        source_version_id: original,
        blob_digest: Buffer.from(sha256Hex(CUT), 'hex'),
      })
      assert.isTrue(published.some((bytes) => bytes.equals(CUT)))
      assert.strictEqual(written('media_preview')[0]!.version_id, crop.versionId)
      const [result] = written('media_decode_result')
      assert.include(String(result!.decoder_build), PDF_EXTRACT_TOOLCHAIN)
    })

    test('a refused cut keeps its reason and makes no version', async (t) => {
      for (const [reason, state] of [
        ['page_range_out_of_bounds', 'unsupported'],
        ['pdf_encrypted', 'encrypted'],
        ['pdf_malformed', 'malformed'],
        ['pdf_too_many_pages', 'limit_exceeded'],
      ]) {
        await decoding(
          t,
          decoderReply({ state: 'refused', toolchain: PDF_EXTRACT_TOOLCHAIN, reason }),
        )
        const { run, written } = worker(waiting)

        await run()

        assert.deepInclude(written('media_decode_result')[0], { state, reason })
        assert.lengthOf(written('media_version'), 0)
      }
    })
  })

  test('a file the decoder rejects is settled with its reason and no page', async (t) => {
    await decoding(t, decoderReply({ state: 'malformed', pages: [] }))
    // A JPEG without its end marker (`truncated_jpeg` in `media-decoder/src/decode.ts`).
    const { run, written } = worker({ upload: Buffer.from([255, 216, 255, 224]) })

    await run()

    assert.strictEqual(written('media_decode_result')[0]!.state, 'malformed')
    assert.lengthOf(written('media_preview'), 0)
  })

  test('a failure that says nothing of the file is settled as interrupted, and logged', async (t) => {
    const logs = captureLogs(t)
    await decoding(t)
    const { run, written } = worker({ read: () => Promise.reject(new Error('disk')) })

    await run()

    assert.strictEqual(written('media_decode_result')[0]!.state, 'interrupted')
    assert.deepInclude(logs.records[0], {
      event: 'media_decode_interrupted',
      command_id: COMMAND,
      batch_id: FAKE_BATCH,
    })
  })

  test('a crop without its recipe is not decoded as the whole file', async (t) => {
    captureLogs(t)
    const { packets } = await decoding(t)
    const { run, written } = worker({ derivation: crop.versionId, recipe: null })

    await run()

    assert.lengthOf(packets, 0)
    assert.strictEqual(written('media_decode_result')[0]!.state, 'interrupted')
  })

  test('a claimed command the dispatcher is too busy for is kept for later', async (t) => {
    await decoding(t)
    const { run, written } = worker({
      read: () => Promise.reject(new DecoderDispatcherBusyError()),
    })

    assert.strictEqual(await run(), 'deferred')
    assert.deepEqual(written('media_decode_deferral'), [{ command_id: COMMAND }])
    assert.lengthOf(written('media_decode_result'), 0)
  })

  test('a deferred command is taken by its deferral, once', async (t) => {
    const { packets } = await decoding(t)

    assert.strictEqual(await worker({ deferred: true }).run(), 'decoded')
    assert.strictEqual(await worker({ deferred: true, overtaken: true }).run(), 'idle')
    assert.strictEqual(await worker({ overtaken: true }).run(), 'idle')
    assert.lengthOf(packets, 1)
  })

  test('nothing is claimed while no slot is free', async (t) => {
    const { socket } = await decoding(t)
    const holder = await reserveDispatcher(socket, DECODER_IMAGE)
    const { run, queries } = worker()

    assert.strictEqual(await run(), 'busy')
    assert.lengthOf(queries, 0)
    holder!.release()
  })

  test('the worker goes on after a command, and rests without one', async (t) => {
    await decoding(t)
    const process = ({ pool, binding, store }: ReturnType<typeof worker>) =>
      processMediaCommand(pool, store, binding, DECODER_IMAGE, {})

    assert.isTrue(await process(worker()))
    assert.isFalse(await process(worker(null)))
  })
})
