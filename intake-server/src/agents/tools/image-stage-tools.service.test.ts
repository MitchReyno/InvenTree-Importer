import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { assert, beforeAll, describe, test } from 'vitest'
import {
  validate,
  type MediaLitViewRecipeDto,
  type SessionInspectRegionArgsDto,
  type SessionMatchLogoArgsDto,
} from '@invimport/contracts'
import {
  checkedGridInput,
  checkedLogoMatchInput,
  checkedPreviewInput,
  type GridInput,
  type GridResult,
  type LogoMatchInput,
  type LogoMatchResult,
  type PreviewInput,
  type PreviewResult,
} from '@invimport/media-decoder/protocol'
import {
  assertMediaGridOutputHeader,
  assertMediaLogoMatchOutputHeader,
  assertMediaPreviewOutputHeader,
  MEDIA_TOOLCHAIN,
} from '@invimport/contracts/media'
import { sha256Hex } from '@invimport/test-kit'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { sessionPrincipal } from '#test/support/session-principals.ts'
import { inspectRegionPlan, matchLogoPlan, previewImagesPlan } from './image-stage-tools.service.ts'
import type { SessionImageOperations } from './image-tools.service.ts'
import { ToolRefusal } from './refusal.ts'

describe('image stage tools', () => {
  const PAGE = { width: 800, height: 600 }
  /** One uploaded photo each, so each is its own evidence. */
  const deliverable = Array.from({ length: 5 }, () => ({
    evidence_id: randomUUID(),
    version_id: randomUUID(),
  }))
  const versions = deliverable.map((photo) => photo.version_id)
  const [{ evidence_id: evidence }] = deliverable
  const digest = 'a'.repeat(64)

  /** Every photo's page preview: a mark in the view below, and a part in the region below. */
  let bytes: Buffer
  beforeAll(async () => {
    const background = { r: 200, g: 200, b: 190 }
    const marks = `<svg width="800" height="600"><circle cx="60" cy="60" r="25"/>
      <rect x="455" y="355" width="30" height="25"/></svg>`
    bytes = await sharp({ create: { ...PAGE, channels: 3, background } })
      .composite([{ input: Buffer.from(marks) }])
      .png()
      .toBuffer()
  })

  /** Decoded pages of present originals, as `selectToolPage` returns them. */
  async function client() {
    const { pool, queries } = fakePool([
      {
        match: 'LEFT JOIN public.media_preview',
        reply: ([, version]) => [
          {
            evidence_id: deliverable.find((photo) => photo.version_id === version)!.evidence_id,
            kind: 'original',
            version_digest: digest,
            removed: false,
            ...PAGE,
            preview_digest: sha256Hex(bytes),
            preview_bytes: String(bytes.length),
          },
        ],
      },
    ])
    return { client: await pool.connect(), queries }
  }

  /** A blank PNG of the size the decoder draws. */
  async function drawn(width: number, height: number) {
    const create = { width, height, channels: 3 as const, background: 'white' }
    return { width, height, bytes: await sharp({ create }).png().toBuffer() }
  }

  /** The decoder reads each page's PNG header before anything else. */
  async function requirePagePng(page: { bytes: Buffer; width: number; height: number }) {
    const { format, width, height } = await sharp(page.bytes).metadata()
    assert.deepEqual([format, width, height], ['png', page.width, page.height])
  }

  const headerOf = (image: Awaited<ReturnType<typeof drawn>>) => ({
    width: image.width,
    height: image.height,
    digest: sha256Hex(image.bytes),
    byte_size: image.bytes.length,
  })

  // What the decoder's `renderGrid` returns for this page and the two requests below.
  const wholePageGrid = {
    region: { x: 0, y: 0, ...PAGE },
    scale: 1.5,
    step: 100,
    x_labels: [100, 200, 300, 400, 500, 600, 700],
    y_labels: [100, 200, 300, 400, 500],
    boxes: [],
  }
  const quarter = { x: 400, y: 300, width: 400, height: 300 }
  const quarterGrid = {
    region: quarter,
    scale: 2.25,
    step: 25,
    x_labels: [425, 450, 475, 500, 525, 550, 575, 600, 625, 650, 675, 700, 725, 750, 775],
    y_labels: [325, 350, 375, 400, 425, 450, 475, 500, 525, 550, 575],
    boxes: [
      {
        name: 'Marking',
        drawn_label: 'Marking',
        box: { x: 460, y: 360, width: 20, height: 10 },
        aspect: 2,
        margins: { left: -10, right: -20, top: -10, bottom: -20 },
        clips: true,
        off_centre: [],
      },
    ],
  }

  // The logo set's best matches for one view, as `matchLogo` ranked them.
  const ranked = [
    ['gennum', 'Gennum', 'stripe', 'p11-stripe-1.png', 0.899],
    ['sss', 'Solid State Scientific', 'pict', 'p12-pict-1.png', 0.817],
    ['jetkey', 'Jetkey', 'mono', 'p01-mono-1.png', 0.725],
    ['umc', 'UMC, United Microelectronics Corp.', 'circ', 'p05-circ-1.png', 0.724],
    ['att', 'AT&T', 'circ', 'p05-circ-1.png', 0.707],
    ['sames', 'Sames Pty Ltd.', 'circ', 'p05-circ-1.png', 0.702],
    ['dynex', 'Dynex', 'circ', 'p05-circ-1.png', 0.69],
    ['rectron', 'Rectron', 'quad', 'p09-quad-2.png', 0.68],
    ['pretec', 'Pretec', 'quad', 'p09-quad-2.png', 0.675],
    ['tundra', 'Tundra', 'circ', 'p07-circ-3.png', 0.671],
  ].map(([id, manufacturer, family, page, score]) => ({
    id: String(id),
    manufacturer: String(manufacturer),
    family: String(family),
    page: String(page),
    score: Number(score),
  }))

  /** The outcome of a crop of `view` below, which no light setting changed. */
  const renderedCrop = (label: string) => ({
    state: 'rendered' as const,
    label,
    width: 100,
    height: 80,
    flags: [],
    white_balance_gains: null,
  })

  /**
   * Operations that check each input as the decoder does and answer in its output contract: the
   * grid of the region asked for, the best `top` logos on a sheet of four columns with the query
   * first (`media-decoder/src/logo-match.ts`), and one outcome per crop, in order, on a montage
   * of four columns (`media-decoder/src/preview.ts`).
   */
  function operations(failure?: 'malformed' | 'limit_exceeded') {
    const inputs: { grid: GridInput[]; logo: LogoMatchInput[]; preview: PreviewInput[] } = {
      grid: [],
      logo: [],
      preview: [],
    }
    const ready = { state: 'ready', toolchain: MEDIA_TOOLCHAIN } as const
    const failed = failure && { state: failure, toolchain: MEDIA_TOOLCHAIN }
    const run: SessionImageOperations = {
      grid: async (input): Promise<GridResult> => {
        checkedGridInput(input)
        await requirePagePng(input)
        inputs.grid.push(input)
        const grid = input.region ? quarterGrid : wholePageGrid
        const image = await (input.region ? drawn(900, 675) : drawn(1200, 900))
        assertMediaGridOutputHeader(failed ?? { ...ready, ...grid, image: headerOf(image) })
        return failed ?? { ...ready, ...grid, image }
      },
      logo: async (input): Promise<LogoMatchResult> => {
        checkedLogoMatchInput(input)
        await requirePagePng(input)
        inputs.logo.push(input)
        const candidates = ranked.slice(0, input.top)
        const sheet = await drawn(1000, 140 * Math.ceil((candidates.length + 1) / 4))
        assertMediaLogoMatchOutputHeader(failed ?? { ...ready, candidates, sheet: headerOf(sheet) })
        return failed ?? { ...ready, candidates, sheet }
      },
      preview: async (input): Promise<PreviewResult> => {
        checkedPreviewInput(input)
        await Promise.all(input.pages.map(requirePagePng))
        inputs.preview.push(input)
        const crops = input.crops.map((crop) => renderedCrop(crop.label))
        const montage = await drawn(1440, 382 * Math.ceil(crops.length / 4))
        assertMediaPreviewOutputHeader(failed ?? { ...ready, crops, montage: headerOf(montage) })
        return failed ?? { ...ready, crops, montage }
      },
    }
    return { run, inputs }
  }

  function inspect(fields: Partial<SessionInspectRegionArgsDto> = {}) {
    const args = { evidence_id: evidence, ...fields }
    validate('SessionInspectRegionArgs', args)
    return inspectRegionPlan(args)
  }

  const view: SessionMatchLogoArgsDto['view'] = {
    region: { x: 10, y: 20, width: 100, height: 80 },
    quarter_turns: 0,
    straighten_millidegrees: 0,
  }

  function match(fields: Partial<SessionMatchLogoArgsDto> = {}) {
    const args = { evidence_id: evidence, view, ...fields }
    validate('SessionMatchLogoArgs', args)
    return matchLogoPlan(args)
  }

  function recipe(version: string): MediaLitViewRecipeDto {
    return {
      version: 'bench-intake-view/2',
      source_version_id: version,
      source_digest: digest,
      page: 1,
      page_width: PAGE.width,
      page_height: PAGE.height,
      view,
      light: {
        white_balance: false,
        contrast_clip_permille: null,
        gamma_thousandths: null,
        sharpen: false,
      },
    }
  }

  function preview(crops: { label: string; recipe: MediaLitViewRecipeDto }[]) {
    const args = { crops }
    validate('SessionPreviewImagesArgs', args)
    return previewImagesPlan(args)
  }

  async function refusal(work: Promise<unknown>) {
    const error = await work.then(
      () => undefined,
      (thrown: unknown) => thrown,
    )
    assert.instanceOf(error, ToolRefusal)
    return { code: error.code, message: error.message, issues: error.listIssues() }
  }

  type Plan = ReturnType<typeof inspect>

  async function planned(
    plan: Plan,
    stage: 'examine' | 'research' | 'images',
    run = operations().run,
    input: 6 | 7 = 7,
  ) {
    const { client: db } = await client()
    return plan(db, sessionPrincipal({ stage, input }), deliverable, run)
  }

  describe('the stages that have each tool', () => {
    const front = [{ label: 'Front', recipe: recipe(versions[0]) }]
    for (const { tool, plan, stages } of [
      { tool: 'inspect_region', plan: inspect(), stages: ['examine', 'images'] },
      { tool: 'match_logo', plan: match(), stages: ['examine', 'research'] },
      { tool: 'preview_images', plan: preview(front), stages: ['images'] },
    ]) {
      test(`${tool} runs in ${stages.join(' and ')} and is refused elsewhere`, async () => {
        for (const stage of ['examine', 'research', 'images'] as const) {
          if (stages.includes(stage)) {
            assert.lengthOf((await planned(plan, stage)).pages, 1)
            continue
          }
          assert.deepEqual(await refusal(planned(plan, stage)), {
            code: 'tool_not_allowed',
            message: `This session has no ${tool} tool.`,
            issues: undefined,
          })
        }
      })
    }

    test('a /6 session has no image tool, whatever its stage', async () => {
      assert.deepEqual(await refusal(planned(inspect(), 'images', operations().run, 6)), {
        code: 'tool_not_allowed',
        message: 'This session has no inspect_region tool.',
        issues: undefined,
      })
    })
  })

  describe('inspect_region', () => {
    test('the grid is 1,200 pixels wide over the whole page unless the agent says', async () => {
      const { run, inputs } = operations()
      const plan = await planned(inspect(), 'images', run)

      assert.deepEqual(await plan.run([bytes]), {
        kind: 'ready',
        fields: { grid: wholePageGrid },
        image: await drawn(1200, 900),
      })
      assert.deepEqual(inputs.grid, [
        {
          version: 'media-grid/1',
          digest: sha256Hex(bytes),
          bytes,
          ...PAGE,
          region: null,
          preview_width: 1200,
          step: null,
          object: null,
          boxes: [],
        },
      ])
    })

    test('what the agent asks for reaches the decoder', async () => {
      const { run, inputs } = operations()
      const asked = {
        region: quarter,
        preview_width: 900,
        step: 25,
        object: { x: 450, y: 350, width: 50, height: 40 },
        boxes: [{ name: 'Marking', box: { x: 460, y: 360, width: 20, height: 10 } }],
      }
      const plan = await planned(inspect(asked), 'images', run)

      assert.deepEqual(await plan.run([bytes]), {
        kind: 'ready',
        fields: { grid: quarterGrid },
        image: await drawn(900, 675),
      })

      const { region: sent, preview_width, step, object, boxes } = inputs.grid[0]
      assert.deepEqual({ region: sent, preview_width, step, object, boxes }, asked)
    })

    test('a region one pixel past the page is refused at its own field', async () => {
      const past = { x: 401, y: 0, width: 400, height: 10 }
      for (const [fields, path] of [
        [{ region: past }, '/region'],
        [{ object: past }, '/object'],
        [{ boxes: [{ name: 'Marking', box: past }] }, '/boxes/0/box'],
      ] as const) {
        const args = { ...fields } as Partial<SessionInspectRegionArgsDto>
        assert.deepEqual(await refusal(planned(inspect(args), 'images')), {
          code: 'validation_failed',
          message: 'The region must lie within the page preview, 800 × 600 pixels.',
          issues: [{ path, rule: 'maximum', reason: 'The region is outside the page preview.' }],
        })
      }
    })
  })

  describe('match_logo', () => {
    test('it returns ten candidates unless the agent says', async () => {
      const { run, inputs } = operations()
      const byDefault = await planned(match(), 'research', run)
      const asked = await planned(match({ top: 3 }), 'research', run)

      assert.deepEqual(await byDefault.run([bytes]), {
        kind: 'ready',
        fields: { candidates: ranked },
        image: await drawn(1000, 420),
      })
      assert.deepEqual(await asked.run([bytes]), {
        kind: 'ready',
        fields: { candidates: ranked.slice(0, 3) },
        image: await drawn(1000, 140),
      })
      assert.deepEqual(
        inputs.logo.map((input) => ({ view: input.view, top: input.top })),
        [
          { view, top: 10 },
          { view, top: 3 },
        ],
      )
    })
  })

  describe('preview_images', () => {
    const crops = (count: number) =>
      versions.slice(0, count).map((version) => ({ label: 'Crop', recipe: recipe(version) }))

    test('crops of one page share it, in the order asked', async () => {
      const { run, inputs } = operations()
      const [first, second] = versions
      const asked = [
        { label: 'Front', recipe: recipe(first) },
        { label: 'Back', recipe: recipe(second) },
        { label: 'Marking', recipe: recipe(first) },
      ]
      const plan = await planned(preview(asked), 'images', run)

      assert.deepEqual(await plan.run([bytes, bytes]), {
        kind: 'ready',
        fields: { crops: [renderedCrop('Front'), renderedCrop('Back'), renderedCrop('Marking')] },
        image: await drawn(1440, 382),
      })
      assert.deepEqual(
        inputs.preview[0].pages.map((page) => page.source_version_id),
        [first, second],
      )
      assert.deepEqual(
        inputs.preview[0].crops.map((crop) => ({ label: crop.label, page: crop.page })),
        [
          { label: 'Front', page: 0 },
          { label: 'Back', page: 1 },
          { label: 'Marking', page: 0 },
        ],
      )
    })

    test('it renders from four pages and refuses a fifth', async () => {
      assert.lengthOf((await planned(preview(crops(4)), 'images')).pages, 4)
      assert.deepEqual(await refusal(planned(preview(crops(5)), 'images')), {
        code: 'validation_failed',
        message: 'A preview renders crops from at most 4 pages; preview fewer at a time.',
        issues: undefined,
      })
    })
  })

  test('a request the decoder refuses keeps its reason, and each tool words it', async () => {
    const front = [{ label: 'Front', recipe: recipe(versions[0]) }]
    for (const { plan, stage, refused } of [
      {
        plan: inspect(),
        stage: 'images',
        refused: {
          malformed: 'The grid could not be drawn for that page or region.',
          limit_exceeded: 'That region is too large to draw a grid over.',
        },
      },
      {
        plan: match(),
        stage: 'research',
        refused: {
          malformed: 'That view doesn’t fit its page once turned and straightened.',
          limit_exceeded: 'That view is too large to match.',
        },
      },
      {
        plan: preview(front),
        stage: 'images',
        refused: {
          malformed: 'The decoder found a crop that doesn’t fit its page.',
          limit_exceeded: 'These crops are too large to preview together; preview fewer at a time.',
        },
      },
    ] as const) {
      for (const failure of ['malformed', 'limit_exceeded'] as const) {
        const checked = await planned(plan, stage, operations(failure).run)
        assert.deepEqual(await checked.run([bytes]), { kind: failure })
        assert.deepEqual(checked.refused, refused)
      }
    }
  })
})
