import type { MediaLitViewRecipeDto } from '@invimport/contracts'
import { DECODER_LABEL_MAX_CHARACTERS } from '@invimport/contracts/media'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import type { ToolPageRow } from '#/media/reads.service.ts'
import {
  configuredImageOperations,
  lotEvidenceIds,
  namedToolPage,
  recipePages,
  requireDecoderLabel,
  requireRegionInPage,
  type ToolPage,
} from '#/agents/tools/image-tools.service.ts'
import { ToolRefusal } from '#/agents/tools/refusal.ts'
import { useSystemClock } from '#test/support/clocks.ts'

useSystemClock()

describe('the photos an image tool may read', () => {
  const [BATCH, PHOTO] = [testId('b', 1), testId('e', 1)]
  const [ORIGINAL, CROP, SECOND] = [testId('7', 1), testId('7', 2), testId('7', 3)]
  const [DIGEST, PREVIEW] = ['a'.repeat(64), 'b'.repeat(64)]

  /** An original's page as `selectToolPage` reads it. */
  const stored = (more: Partial<ToolPageRow> = {}): ToolPageRow => ({
    evidence_id: PHOTO,
    kind: 'original',
    version_digest: DIGEST,
    removed: false,
    width: 400,
    height: 300,
    preview_digest: PREVIEW,
    preview_bytes: '2048',
    ...more,
  })

  const undecoded = { width: null, height: null, preview_digest: null, preview_bytes: null }
  const given = (...versions: string[]) =>
    versions.map((version_id) => ({ evidence_id: PHOTO, version_id }))

  /** The batch's stored versions; every page of one reads the same. */
  function batch(versions: Record<string, ToolPageRow>) {
    return fakePool([
      {
        match: 'public.media_version',
        reply: (values) => {
          const id = values.find((value) => typeof value === 'string' && value in versions)
          return id === undefined ? [] : [versions[id as string]]
        },
      },
    ])
  }

  /** The refusal's code, and the path it asks the agent to correct. */
  async function refused(work: Promise<unknown>) {
    const error = await work.then(
      () => undefined,
      (caught: unknown) => caught,
    )
    assert.isTrue(error instanceof ToolRefusal)
    const refusal = error as ToolRefusal

    return [refusal.code, refusal.listIssues()?.[0].path]
  }

  describe('named by its evidence', () => {
    const named = async (
      versions: Record<string, ToolPageRow>,
      request: { version_id?: string; page?: number; evidence_id?: string } = {},
      deliverable = given(...Object.keys(versions)),
    ) => {
      const client = await batch(versions).pool.connect()

      return namedToolPage(client, BATCH, deliverable, { evidence_id: PHOTO, ...request })
    }

    test('its delivered original is read, at the first page unless another is named', async () => {
      const page = {
        evidenceId: PHOTO,
        versionId: ORIGINAL,
        kind: 'original',
        versionDigest: DIGEST,
        page: 1,
        width: 400,
        height: 300,
        previewDigest: PREVIEW,
        previewBytes: 2048,
      }
      assert.deepEqual(await named({ [ORIGINAL]: stored() }), page)
      assert.deepEqual(await named({ [ORIGINAL]: stored() }, { page: 2 }), { ...page, page: 2 })
    })

    test('a derived crop is passed over, and refused when named itself', async () => {
      const versions = { [CROP]: stored({ kind: 'derived' }), [ORIGINAL]: stored() }
      assert.strictEqual((await named(versions)).versionId, ORIGINAL)
      assert.deepEqual(await refused(named(versions, { version_id: CROP })), [
        'validation_failed',
        undefined,
      ])
    })

    test('evidence this session wasn’t given is refused, though the batch holds it', async () => {
      const versions = { [ORIGINAL]: stored() }
      const refusal = ['source_not_delivered', undefined]
      assert.deepEqual(await refused(named(versions, {}, [])), refusal)
      assert.deepEqual(await refused(named(versions, { version_id: SECOND })), refusal)
      assert.deepEqual(await refused(named(versions, { evidence_id: testId('e', 2) })), refusal)
      const elsewhere = named({ [ORIGINAL]: stored({ evidence_id: testId('e', 2) }) })
      assert.deepEqual(await refused(elsewhere), refusal)
    })

    test('a removed photo, or a page not decoded yet, is refused', async () => {
      const removed = named({ [ORIGINAL]: stored({ removed: true }) })
      assert.deepEqual(await refused(removed), ['media_evidence_removed', undefined])
      const pending = named({ [ORIGINAL]: stored(undecoded) })
      assert.deepEqual(await refused(pending), ['validation_failed', undefined])
    })
  })

  describe('named by crop recipes', () => {
    const recipe = (more: Partial<MediaLitViewRecipeDto> = {}): MediaLitViewRecipeDto => ({
      version: 'bench-intake-view/2',
      source_version_id: ORIGINAL,
      source_digest: DIGEST,
      page: 1,
      page_width: 400,
      page_height: 300,
      view: {
        region: { x: 0, y: 0, width: 400, height: 300 },
        quarter_turns: 0,
        straighten_millidegrees: 0,
      },
      light: {
        white_balance: false,
        contrast_clip_permille: null,
        gamma_thousandths: null,
        sharpen: false,
      },
      ...more,
    })

    async function pages(
      recipes: MediaLitViewRecipeDto[],
      versions: Record<string, ToolPageRow> = { [ORIGINAL]: stored(), [SECOND]: stored() },
      deliverable = given(...Object.keys(versions)),
    ) {
      const database = batch(versions)
      const named = recipes.map((item, index) => ({ recipe: item, path: `/crops/${index}` }))
      const found = await recipePages(await database.pool.connect(), BATCH, deliverable, named)

      return { ...found, reads: database.queries.length }
    }

    test('each page is read once, in the order it is first used', async () => {
      const second = recipe({ source_version_id: SECOND })
      const found = await pages([recipe(), second, recipe(), recipe({ page: 2 })])
      assert.deepEqual(
        found.pages.map(({ versionId, page }) => [versionId, page]),
        [
          [ORIGINAL, 1],
          [SECOND, 1],
          [ORIGINAL, 2],
        ],
      )
      assert.deepEqual(found.pageOf, [0, 1, 0, 2])
      assert.strictEqual(found.reads, 3)
    })

    test('a photo the session can’t crop is refused, naming the recipe', async () => {
      const source = '/crops/0/source_version_id'
      const only = (row: ToolPageRow) => pages([recipe()], { [ORIGINAL]: row })
      assert.deepEqual(await refused(pages([recipe()], { [ORIGINAL]: stored() }, [])), [
        'source_not_delivered',
        source,
      ])
      assert.deepEqual(await refused(pages([recipe()], {}, given(ORIGINAL))), [
        'source_not_delivered',
        source,
      ])
      assert.deepEqual(await refused(only(stored({ removed: true }))), [
        'media_evidence_removed',
        source,
      ])
      assert.deepEqual(await refused(only(stored({ kind: 'derived' }))), [
        'validation_failed',
        source,
      ])
      assert.deepEqual(await refused(only(stored(undecoded))), [
        'validation_failed',
        '/crops/0/page',
      ])
    })

    test('a recipe that misstates a page is refused, even after one that found it', async () => {
      const past = { x: 1, y: 0, width: 400, height: 300 }
      const wrong: [Partial<MediaLitViewRecipeDto>, string][] = [
        [{ source_digest: 'c'.repeat(64) }, 'source_digest'],
        [{ page_width: 401 }, 'page_width'],
        [{ page_height: 301 }, 'page_width'],
        [{ view: { ...recipe().view, region: past } }, 'view/region'],
      ]
      for (const [more, field] of wrong) {
        assert.deepEqual(await refused(pages([recipe(), recipe(more)])), [
          'validation_failed',
          `/crops/1/${field}`,
        ])
      }
    })
  })

  test('a region may reach its page’s edges but not pass them', async () => {
    const page = { width: 400, height: 300 } as ToolPage
    const require = async (x: number, y: number) =>
      requireRegionInPage({ x, y, width: 100, height: 100 }, page, '/region')
    await require(300, 200)
    for (const past of [require(301, 200), require(300, 201)]) {
      assert.deepEqual(await refused(past), ['validation_failed', '/region'])
    }
  })

  test('a label is measured as the decoder measures it, an emoji as two', async () => {
    const require = async (label: string) => requireDecoderLabel(label, '/label')
    const longest = 'a'.repeat(DECODER_LABEL_MAX_CHARACTERS)
    await require(longest)
    await require(`${longest.slice(2)}🔧`)
    assert.deepEqual(await refused(require(`${longest.slice(1)}🔧`)), [
      'validation_failed',
      '/label',
    ])
  })

  test('image tools are offered only with a decoder image and a way to reach it', () => {
    const image = { INTAKE_MEDIA_DECODER_IMAGE: 'decoder:test' }
    const socket = { INTAKE_MEDIA_DISPATCH_SOCKET: '/run/dispatch.sock' }
    assert.isUndefined(configuredImageOperations({}))
    assert.isUndefined(configuredImageOperations(image))
    assert.isUndefined(configuredImageOperations(socket))
    assert.isUndefined(
      configuredImageOperations({ ...image, INTAKE_MEDIA_LOCAL_DECODER_OWNER: 'own' }),
    )
    assert.isDefined(configuredImageOperations({ ...image, ...socket }))
    assert.isDefined(
      configuredImageOperations({ ...image, INTAKE_MEDIA_LOCAL_DECODER_OWNER: 'shared' }),
    )
  })

  test('a lot’s evidence is given by its ids', async () => {
    const rows = [PHOTO, testId('e', 2)].map((evidence_id) => ({ evidence_id }))
    const { pool } = fakePool([{ match: 'evidence_id', reply: () => rows }])
    const ids = await lotEvidenceIds(await pool.connect(), BATCH, testId('4', 1))
    assert.deepEqual(ids, new Set([PHOTO, testId('e', 2)]))
  })

  describe('a session worker’s image tools', () => {
    test('a session worker never launches decoders itself for its image tools', () => {
      const image = 'sha256:' + 'a'.repeat(64)
      // Deployment: the dispatcher's socket. Locally: the host's shared owner, which the media
      // worker's decodes also use. Either way through an owner of the host's decoder slots.
      assert.ok(
        configuredImageOperations({
          INTAKE_MEDIA_DECODER_IMAGE: image,
          INTAKE_MEDIA_DISPATCH_SOCKET: '/run/decoder/worker.sock',
        }),
      )
      assert.ok(
        configuredImageOperations({
          INTAKE_MEDIA_DECODER_IMAGE: image,
          INTAKE_MEDIA_LOCAL_DECODER_OWNER: 'shared',
        }),
      )
      // Without the pinned image, or with neither a socket nor the local owner selected, they are refused.
      assert.strictEqual(
        configuredImageOperations({ INTAKE_MEDIA_DECODER_IMAGE: image }),
        undefined,
      )
      assert.strictEqual(
        configuredImageOperations({ INTAKE_MEDIA_DISPATCH_SOCKET: '/run/decoder/worker.sock' }),
        undefined,
      )
      assert.strictEqual(configuredImageOperations({}), undefined)
    })
  })
})
