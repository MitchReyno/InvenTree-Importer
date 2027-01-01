import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import type { MediaLitViewRecipeDto } from '@invimport/contracts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { running, type StageToolResult } from '#test/support/stage-sessions.ts'
import { childImageOperations } from '#test/support/decoder-child.ts'
import { fakeImageOperations } from '#test/support/fake-image-operations.ts'
import { batchPhoto, removeBatchPhoto } from '#test/support/batch-photo.ts'
import { stageJob } from '#test/support/stage-outputs.ts'
import { sessionTools } from '#/agents/tools/handlers.service.ts'
import type { SessionImageOperations } from '#/agents/tools/image-tools.service.ts'

useSystemClock()

describe('image-tools', () => {
  type Batch = Awaited<ReturnType<typeof formedBatch>>
  type Result = StageToolResult

  function tools(batch: Batch, operations?: SessionImageOperations) {
    return sessionTools({
      pool: batch.fixture.runner.pool,
      writerPool: batch.fixture.writer.pool,
      config: batch.fixture.config,
      store: batch.store,
      statusIntervalMs: 0,
      imageBudget: new Map(),
      figurePreviewWaitMs: 0,
      imageOperations: operations,
    })
  }

  function recipe(
    source: Awaited<ReturnType<typeof batchPhoto>>,
    region = { x: 100, y: 50, width: 300, height: 200 },
  ): MediaLitViewRecipeDto {
    return {
      version: 'bench-intake-view/2',
      source_version_id: source.id,
      source_digest: source.digest,
      page: 1,
      page_width: source.width,
      page_height: source.height,
      view: { region, quarter_turns: 1, straighten_millidegrees: 3500 },
      light: {
        white_balance: false,
        contrast_clip_permille: null,
        gamma_thousandths: null,
        sharpen: false,
      },
    }
  }

  test('an image rendered while its photo was removed is not returned', async (t) => {
    const batch = await formedBatch(t, { images: true })
    const source = await batchPhoto(batch)
    const real = childImageOperations()
    let release: () => void = () => {}
    const started = new Promise<void>((resolve) => {
      release = resolve
    })
    let rendering: () => void = () => {}
    const isRendering = new Promise<void>((resolve) => {
      rendering = resolve
    })
    const paused: SessionImageOperations = {
      ...real,
      grid: async (input) => {
        rendering()
        await started
        return real.grid(input)
      },
    }
    const session = tools(batch, paused)
    const images = await stageJob(batch, '16 mhz crystal', 'images')
    const imager = await running(batch.fixture, images.attemptId)
    const call = session.inspect_region(imager, { evidence_id: source.evidence_id })
    await isRendering
    await removeBatchPhoto(batch)
    release()
    const output = await call
    assert.strictEqual((output.result as Result).error, 'media_evidence_removed')
    assert.strictEqual(output.images, undefined)
  })

  test('fakeImageOperations agrees with the real decoder child on the outcomes moved cases assert', async (t) => {
    const batch = await formedBatch(t, { images: true })
    const images = await stageJob(batch, '16 mhz crystal', 'images')
    const research = await stageJob(batch, '16 mhz crystal', 'research')
    const imager = await running(batch.fixture, images.attemptId)
    const researcher = await running(batch.fixture, research.attemptId)
    const source = await batchPhoto(batch)

    const realSession = tools(batch, childImageOperations())
    const fakeSession = tools(batch, fakeImageOperations())

    const gridArgs = {
      evidence_id: source.evidence_id,
      region: { x: 100, y: 50, width: 300, height: 200 },
      preview_width: 600,
      boxes: [{ name: 'part', box: { x: 150, y: 80, width: 120, height: 120 } }],
    }
    const [realGrid, fakeGrid] = await Promise.all([
      realSession.inspect_region(imager, gridArgs),
      fakeSession.inspect_region(imager, gridArgs),
    ])
    assert.strictEqual(realGrid.result.ok, true)
    assert.strictEqual(fakeGrid.result.ok, true)
    assert.deepEqual(
      (fakeGrid.result as Result).grid!.region,
      (realGrid.result as Result).grid!.region,
    )
    assert.strictEqual(
      (fakeGrid.result as Result).grid!.boxes[0].name,
      (realGrid.result as Result).grid!.boxes[0].name,
    )
    assert.strictEqual(fakeGrid.images?.length, realGrid.images?.length)

    const previewArgs = { crops: [{ label: 'part', recipe: recipe(source) }] }
    const [realPreview, fakePreview] = await Promise.all([
      realSession.preview_images(imager, previewArgs),
      fakeSession.preview_images(imager, previewArgs),
    ])
    assert.strictEqual(realPreview.result.ok, true)
    assert.strictEqual(fakePreview.result.ok, true)
    assert.deepEqual(
      (fakePreview.result as Result).crops!.map((crop) => [crop.label, crop.state]),
      (realPreview.result as Result).crops!.map((crop) => [crop.label, crop.state]),
    )
    assert.strictEqual(fakePreview.images?.length, realPreview.images?.length)

    const logoArgs = {
      evidence_id: source.evidence_id,
      view: {
        region: { x: 100, y: 50, width: 300, height: 200 },
        quarter_turns: 0 as const,
        straighten_millidegrees: 0,
      },
      top: 3,
    }
    const [realLogo, fakeLogo] = await Promise.all([
      realSession.match_logo(researcher, logoArgs),
      fakeSession.match_logo(researcher, logoArgs),
    ])
    assert.strictEqual(realLogo.result.ok, true)
    assert.strictEqual(fakeLogo.result.ok, true)
    assert.strictEqual(
      Array.isArray((fakeLogo.result as Result).candidates),
      Array.isArray((realLogo.result as Result).candidates),
    )
    assert.strictEqual(fakeLogo.images?.length, realLogo.images?.length)

    // Direct operation agreement on an overrunning region (tools refuse overruns before calling
    // operations, so call the operations directly to check clipping, step and image size).
    const previewRow = (
      await batch.fixture.db.pool.query<{
        width: number
        height: number
        digest: string
      }>(
        `SELECT p.width, p.height, encode(p.blob_digest,'hex') AS digest
         FROM media_preview p WHERE p.version_id=$1 AND p.page=1`,
        [source.id],
      )
    ).rows[0]
    const pageBytes = await batch.store!.read(previewRow.digest)
    const overrunInput = {
      version: 'media-grid/1' as const,
      digest: previewRow.digest,
      width: previewRow.width,
      height: previewRow.height,
      bytes: pageBytes,
      region: { x: 700, y: 0, width: 300, height: 200 },
      preview_width: 600,
      step: null,
      object: null,
      boxes: [],
    }
    const [realOverrun, fakeOverrun] = await Promise.all([
      childImageOperations().grid(overrunInput),
      fakeImageOperations().grid(overrunInput),
    ])
    if (realOverrun.state !== 'ready' || fakeOverrun.state !== 'ready') {
      throw new Error(
        `expected ready grid, got real=${realOverrun.state} fake=${fakeOverrun.state}`,
      )
    }
    assert.deepEqual(fakeOverrun.region, realOverrun.region)
    assert.strictEqual(fakeOverrun.step, realOverrun.step)
    assert.deepEqual(
      [fakeOverrun.image.width, fakeOverrun.image.height],
      [realOverrun.image.width, realOverrun.image.height],
    )
  })
})
