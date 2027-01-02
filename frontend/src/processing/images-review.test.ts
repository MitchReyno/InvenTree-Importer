import { describe, expect, it } from 'vitest'
import {
  MEDIA_STOCK_IMAGES_MAX,
  validate,
  type MediaLitViewRecipeDto,
  type ProcessingImageCropDto,
  type ProcessingImageSelectionDto,
  type ProcessingImagesProposalDto,
} from '@invimport/contracts'
import { viewSizes } from '@invimport/contracts/media'
import {
  adjustmentChips,
  confirmedPlacement,
  confirmRemovals,
  cropAspect,
  cropSourceLine,
  cropStateText,
  defaultChoices,
  newestProposals,
  redoMessage,
  removalLine,
  sameLitRecipe,
  selectImagesChange,
  tooManyStockImages,
  unchoosableReason,
  unseenChosen,
} from './images-review'

const id = (n: number) => `20000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

const LOT = id(1)

/** A recipe whose region starts `x` pixels in, so each crop has its own. */
const recipe = (
  x: number,
  view: Partial<MediaLitViewRecipeDto['view']> = {},
  light: Partial<MediaLitViewRecipeDto['light']> = {},
): MediaLitViewRecipeDto => ({
  version: 'bench-intake-view/2',
  source_version_id: id(20),
  source_digest: 'a'.repeat(64),
  page: 1,
  page_width: 4000,
  page_height: 3000,
  view: {
    region: { x, y: 0, width: 1400, height: 700 },
    quarter_turns: 0,
    straighten_millidegrees: 0,
    ...view,
  },
  light: {
    white_balance: false,
    contrast_clip_permille: null,
    gamma_thousandths: null,
    sharpen: false,
    ...light,
  },
})

const crop = (
  index: number,
  role: ProcessingImageCropDto['role'],
  change: Partial<ProcessingImageCropDto> = {},
): ProcessingImageCropDto => ({
  index,
  role,
  recipe: recipe(index),
  sizes: viewSizes(recipe(index)),
  flags: [],
  state: 'ready',
  evidence_id: id(21),
  evidence_label: 'IMG_3011',
  document: false,
  ...change,
})

function proposal(crops: ProcessingImageCropDto[], n = 1, lot = LOT): ProcessingImagesProposalDto {
  const value: ProcessingImagesProposalDto = {
    proposal_id: id(100 + n),
    job_id: id(3),
    attempt_id: id(4),
    lot_id: lot,
    summary: 'The packet and its label',
    created_at: '2026-11-24T00:00:00.000Z',
    stale: false,
    crops,
  }
  validate('ProcessingImagesProposal', value)

  return value
}

/** Confirmed images made from these recipes. */
function selection(
  part: MediaLitViewRecipeDto | null,
  stock: MediaLitViewRecipeDto[] = [],
  state: 'ready' | 'queued' | 'malformed' = 'ready',
): ProcessingImageSelectionDto {
  const item = (each: MediaLitViewRecipeDto) => ({ version_id: id(30), recipe: each, state })

  const value: ProcessingImageSelectionDto = {
    lot_id: LOT,
    revision: '1',
    part_image: part && item(part),
    stock_images: stock.map(item),
  }
  validate('ProcessingImageSelection', value)

  return value
}

describe('newestProposals', () => {
  it('keeps the first the read lists for each lot', () => {
    const crops = [crop(1, 'part_image')]
    const [newest, older, other] = [
      proposal(crops, 1),
      proposal(crops, 2),
      proposal(crops, 3, id(2)),
    ]

    expect(
      newestProposals({ media_revision: '1', proposals: [newest, older, other], selections: [] }),
    ).toEqual([newest, other])
  })
})

describe('sameLitRecipe', () => {
  it('ignores the order of the fields', () => {
    const { light, view, ...rest } = recipe(1)

    expect(sameLitRecipe(recipe(1), { light, view, ...rest })).toBe(true)
  })

  it.each([
    { ...recipe(1), source_version_id: id(9) },
    { ...recipe(1), source_digest: 'b'.repeat(64) },
    { ...recipe(1), page: 2 },
    { ...recipe(1), page_width: 1 },
    { ...recipe(1), page_height: 1 },
    recipe(2),
    recipe(1, { region: { x: 1, y: 1, width: 1400, height: 700 } }),
    recipe(1, { region: { x: 1, y: 0, width: 1, height: 700 } }),
    recipe(1, { region: { x: 1, y: 0, width: 1400, height: 1 } }),
    recipe(1, { quarter_turns: 1 }),
    recipe(1, { straighten_millidegrees: 1 }),
    recipe(1, {}, { white_balance: true }),
    recipe(1, {}, { contrast_clip_permille: 1 }),
    recipe(1, {}, { gamma_thousandths: 1100 }),
    recipe(1, {}, { sharpen: true }),
  ])('tells a recipe that differs in any one thing: %#', (other) => {
    expect(sameLitRecipe(recipe(1), other)).toBe(false)
  })
})

describe('defaultChoices', () => {
  const crops = proposal([
    crop(1, 'part_image', { state: 'preparing' }),
    crop(2, 'part_image'),
    crop(3, 'part_image'),
    crop(4, 'stock_image'),
    crop(5, 'stock_image', { state: 'failed' }),
    crop(6, 'stock_image'),
    crop(7, 'extra'),
  ])

  it('starts from the first Part image and every stock crop that can be seen', () => {
    expect(defaultChoices(crops, undefined)).toEqual({ partIndex: 2, stockIndexes: [4, 6] })
  })

  it('starts from what was confirmed, in the order it was confirmed', () => {
    expect(defaultChoices(crops, selection(recipe(3), [recipe(6), recipe(4), recipe(6)]))).toEqual({
      partIndex: 3,
      stockIndexes: [6, 4],
    })
    expect(defaultChoices(crops, selection(null))).toEqual({ partIndex: null, stockIndexes: [] })
  })

  it('leaves out a confirmed image this proposal has no rendered crop for', () => {
    expect(defaultChoices(crops, selection(recipe(99), [recipe(5)]))).toEqual({
      partIndex: null,
      stockIndexes: [],
    })
  })
})

describe('choosing crops', () => {
  const crops = proposal([
    crop(1, 'part_image'),
    crop(2, 'stock_image', { state: 'preparing' }),
    crop(3, 'stock_image'),
    crop(4, 'extra', { state: 'failed' }),
  ])

  it('finds the chosen ones that nobody has seen', () => {
    const unseen = (partIndex: number | null, stockIndexes: number[]) =>
      unseenChosen(crops, { partIndex, stockIndexes }).map((each) => each.index)

    expect(unseen(1, [3])).toEqual([])
    expect(unseen(1, [2, 3])).toEqual([2])
    // An extra can't be chosen in either role.
    expect(unseen(4, [4])).toEqual([])
  })

  it('confirms them by their recipes, stock images in the chosen order', () => {
    const change = selectImagesChange(crops, { partIndex: 1, stockIndexes: [3, 2, 99] })

    expect(change).toEqual({
      kind: 'select_images',
      subject_id: LOT,
      part_image: recipe(1),
      stock_images: [recipe(3), recipe(2)],
    })
    expect(selectImagesChange(crops, { partIndex: 3, stockIndexes: [1] })).toMatchObject({
      part_image: null,
      stock_images: [],
    })
  })

  it('limits how many stock images a lot has', () => {
    const many = (count: number) => ({
      partIndex: null,
      stockIndexes: Array.from({ length: count }, (_, index) => index),
    })

    expect(tooManyStockImages(many(MEDIA_STOCK_IMAGES_MAX))).toBe(false)
    expect(tooManyStockImages(many(MEDIA_STOCK_IMAGES_MAX + 1))).toBe(true)
  })

  it('says why one can’t be chosen, and why it shows no picture', () => {
    expect(unchoosableReason('ready')).toBeUndefined()
    expect(cropStateText('ready')).toBeUndefined()
    expect(unchoosableReason('preparing')).toContain('once it’s rendered')
    expect(cropStateText('preparing')).toBe('Rendering…')
    expect(unchoosableReason('failed')).toContain('couldn’t render it')
    expect(cropStateText('failed')).toBe('Couldn’t render this crop')
    expect(unchoosableReason('removed')).toContain('removed from Capture')
    expect(cropStateText('removed')).toBe('Photo removed from Capture')
  })
})

describe('confirmed images', () => {
  it('are found by recipe, in the crop’s own role alone', () => {
    const confirmed = selection(recipe(1), [recipe(2), recipe(3)])

    expect(confirmedPlacement(crop(1, 'part_image'), confirmed)).toEqual({
      kind: 'part',
      state: 'ready',
    })
    expect(confirmedPlacement(crop(3, 'stock_image'), confirmed)).toEqual({
      kind: 'stock',
      position: 2,
      state: 'ready',
    })
    expect(confirmedPlacement(crop(1, 'stock_image'), confirmed)).toBeNull()
    expect(confirmedPlacement(crop(2, 'part_image'), confirmed)).toBeNull()
    expect(confirmedPlacement(crop(2, 'extra'), confirmed)).toBeNull()
    expect(confirmedPlacement(crop(1, 'part_image'), undefined)).toBeNull()
  })

  it('say how their own rendering stands', () => {
    const state = (value: 'queued' | 'malformed') =>
      confirmedPlacement(crop(1, 'part_image'), selection(recipe(1), [], value))?.state

    expect(state('queued')).toBe('preparing')
    expect(state('malformed')).toBe('failed')
  })

  it('that a change drops are named', () => {
    const confirmed = selection(recipe(1), [recipe(2), recipe(3)])

    const removed = (part: MediaLitViewRecipeDto | null, stock: MediaLitViewRecipeDto[]) =>
      confirmRemovals(confirmed, {
        kind: 'select_images',
        subject_id: LOT,
        part_image: part,
        stock_images: stock,
      })

    expect(removed(recipe(1), [recipe(3), recipe(2)])).toEqual([])
    expect(removed(recipe(9), [recipe(2)])).toEqual(['Part image', 'stock image 2'])
    expect(removed(null, [])).toEqual(['Part image', 'stock image 1', 'stock image 2'])
    expect(removalLine(removed(null, []))).toBe(
      'Confirming removes the confirmed Part image, stock image 1 and stock image 2.',
    )
    expect(
      confirmRemovals(
        undefined,
        selectImagesChange(proposal([crop(1, 'extra')]), { partIndex: null, stockIndexes: [] }),
      ),
    ).toEqual([])
    expect(removalLine(['Part image'])).toBe('Confirming removes the confirmed Part image.')
    expect(removalLine([])).toBeUndefined()
  })
})

describe('a crop in words', () => {
  it('lists each adjustment in the order it is applied', () => {
    expect(adjustmentChips(recipe(1))).toEqual(['no adjustments'])
    expect(
      adjustmentChips(
        recipe(
          1,
          { quarter_turns: 3, straighten_millidegrees: -1500 },
          {
            white_balance: true,
            contrast_clip_permille: 0,
            gamma_thousandths: 1100,
            sharpen: true,
          },
        ),
      ),
    ).toEqual([
      '¾ turn',
      'straightened −1.5°',
      'white balance',
      'contrast',
      'gamma 1.10',
      'sharpened',
    ])
    expect([1, 2].map((turns) => adjustmentChips(recipe(1, { quarter_turns: turns })))).toEqual([
      ['¼ turn'],
      ['½ turn'],
    ])
    expect(adjustmentChips(recipe(1, { straighten_millidegrees: 500 }))).toEqual([
      'straightened +0.5°',
    ])
  })

  it('names its photo and region, and the page of a document', () => {
    const photo = crop(5, 'part_image')

    expect(cropSourceLine(photo)).toBe('From IMG_3011 · region 5, 0, 1400 × 700')
    expect(cropSourceLine({ ...photo, document: true })).toBe(
      'From IMG_3011 · region 5, 0, 1400 × 700 · page 1',
    )
  })

  it('takes its shape from the region as turned', () => {
    expect([0, 1, 2, 3].map((turns) => cropAspect(recipe(1, { quarter_turns: turns })))).toEqual([
      { width: 1400, height: 700 },
      { width: 700, height: 1400 },
      { width: 1400, height: 700 },
      { width: 700, height: 1400 },
    ])
  })

  it('is asked for again by proposal, region and page', () => {
    const photo = crop(5, 'part_image')
    const named = `Please redo crop 5 of proposal ${id(101)} (Part image, from IMG_3011 · region 5, 0, 1400 × 700 · page 1)`

    expect(redoMessage(proposal([photo]), photo, ' closer ')).toBe(`${named}: closer`)
    expect(redoMessage(proposal([photo]), photo, ' ')).toBe(`${named}.`)
  })
})
