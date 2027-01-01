import { DecodeError } from '@invimport/contracts/json'
import type { PoolClient } from 'pg'
import {
  validate,
  type MediaLitViewRecipeDto,
  type ProcessingImageSelectionDto,
  type ProcessingImageSelectionItemDto,
} from '@invimport/contracts'
import { retainedDerivedRecipe } from '#/media/projection.ts'
import {
  selectChosenImages,
  selectCurrentImageSelections,
  type CurrentImageRow,
} from './image-selections.repository.ts'
import type { DecodeState, ImageRole } from './image-selection-model.ts'

/** One confirmed image of a lot's current selection, with the derivation that crops it. */
export interface CurrentImage {
  role: ImageRole
  position: number
  derivationId: string
  evidenceId: string
  recipeBytes: Buffer
  recipeDigest: Buffer
  /** Null while the derivation's decode command has no result. */
  state: DecodeState | null
}

/** A lot's latest selection row; one with no items has cleared the lot's images. */
export interface CurrentImageSelection {
  lotId: string
  revision: string
  images: CurrentImage[]
}

function currentImage(row: CurrentImageRow): CurrentImage {
  if (!row.role || row.position === null || !row.derivation_id) {
    throw new DecodeError('image_selection_item_missing')
  }
  if (!row.evidence_id || !row.recipe_bytes || !row.recipe_digest) {
    throw new DecodeError('image_selection_derivation_missing')
  }
  return {
    role: row.role,
    position: row.position,
    derivationId: row.derivation_id,
    evidenceId: row.evidence_id,
    recipeBytes: row.recipe_bytes,
    recipeDigest: row.recipe_digest,
    state: row.state,
  }
}

/** Every lot's latest selection row, ordered by lot id, its images by position. */
export async function currentImageSelections(
  client: PoolClient,
  batchId: string,
): Promise<CurrentImageSelection[]> {
  const result = await selectCurrentImageSelections(client, batchId)
  const selections = new Map<string, CurrentImageSelection>()
  for (const row of result.rows) {
    let selection = selections.get(row.lot_id)
    if (!selection) {
      selection = { lotId: row.lot_id, revision: row.revision, images: [] }
      selections.set(row.lot_id, selection)
    }
    // A selection with no items is one row with no item columns.
    if (row.derivation_id !== null) {
      selection.images.push(currentImage(row))
    }
  }
  return [...selections.values()]
}

export interface ChosenImages {
  /** The version of the image chosen for the lot's Part, null for none. */
  part: string | null
  /** The digest of each stock photo, null while its crop isn't made. */
  stock: (string | null)[]
}

/** The images each lot chose. One that never chose any isn't there. */
export async function chosenImages(client: PoolClient, batchId: string) {
  const { rows } = await selectChosenImages(client, batchId)
  const lots = new Map<string, ChosenImages>()
  for (const row of rows) {
    const chosen = lots.get(row.lot_id) ?? { part: null, stock: [] }
    lots.set(row.lot_id, chosen)
    if (row.role === 'part_image') {
      chosen.part = row.version_id
    } else if (row.role === 'stock_image') {
      chosen.stock.push(row.digest?.toString('hex') ?? null)
    }
  }
  return lots
}

function selectedRecipe(image: CurrentImage): MediaLitViewRecipeDto {
  const recipe = retainedDerivedRecipe(image.recipeBytes, image.recipeDigest)
  if (recipe.version !== 'bench-intake-view/2') {
    throw new DecodeError('image_selection_recipe_invalid')
  }
  return recipe
}

function selectionItem(image: CurrentImage): ProcessingImageSelectionItemDto {
  return {
    version_id: image.derivationId,
    recipe: selectedRecipe(image),
    state: image.state ?? 'queued',
  }
}

/**
 * The Images review's confirmed images: each lot's latest selection, ordered by lot id, including
 * one confirmed or cleared to none. A derived crop's version takes its derivation's id, so it is
 * named before it is decoded.
 */
export async function imageSelections(
  client: PoolClient,
  batchId: string,
): Promise<ProcessingImageSelectionDto[]> {
  const current = await currentImageSelections(client, batchId)
  const projected: ProcessingImageSelectionDto[] = []
  for (const selection of current) {
    const partImage = selection.images.find((image) => image.role === 'part_image')
    const stockImages = selection.images.filter((image) => image.role === 'stock_image')
    const dto: ProcessingImageSelectionDto = {
      lot_id: selection.lotId,
      revision: selection.revision,
      part_image: partImage ? selectionItem(partImage) : null,
      stock_images: stockImages.map(selectionItem),
    }
    validate('ProcessingImageSelection', dto)
    projected.push(dto)
  }
  return projected
}
