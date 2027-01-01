import {
  fullDocumentArtifactKey,
  partDestinationKey,
} from '#/execution/attachments/part-attachment-plan.ts'
import { logicalEffectKey, type PartBinding } from '#/execution/effects/effects-plan.ts'
import { existingPartChangeKey } from '#/execution/effects/existing-part-changes.ts'
import {
  manufacturerDatasheetKey,
  type ManufacturerDatasheet,
} from '#/execution/effects/manufacturer-datasheets.ts'
import {
  buildRealServerPlan,
  type StageEffectsPlanInput,
} from '#/execution/effects/stage-effects-plan.ts'
import type { MediaPlanEvidence } from '#/execution/media-plan.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import { FULL_DATASHEET_COMMENT } from '@invimport/contracts/media'
import { DATASHEET_COMMENT } from '#/inventory/datasheet.ts'
import { evidence, EXISTING_PART, id, part, SCOPE, SOURCE } from './effects-run-plan.ts'
import { changesPlanInput, manufacturerPartAddition } from './existing-part-changes.ts'

/** A whole data book, and the pages cut from it. */
export const BOOK = evidence(502, 'application/pdf')
export const PAGES = cutFrom(BOOK, evidence(503, 'application/pdf'), 'c'.repeat(64))

/** The same book, over what InvenTree takes. */
export const LARGE_BOOK = { ...BOOK, byteSize: String(10 * 1024 * 1024 + 1) }

/** `file` as pages cut from `book`. */
export function cutFrom(
  book: MediaPlanEvidence,
  file: Pick<MediaPlanEvidence, 'versionId' | 'blobDigest' | 'byteSize'>,
  recipeDigest: string,
): MediaPlanEvidence {
  return {
    ...file,
    mediaType: 'application/pdf',
    evidenceId: book.evidenceId,
    kind: 'derived',
    originalVersionId: book.versionId,
    originalDigest: book.blobDigest,
    recipeDigest,
  }
}

const NEW_PART = id(401)
/** The manufacturer part InvenTree already has. */
export const HELD_MAKER_PART = '88'
const added = manufacturerPartAddition()

/** The manufacturer part a datasheet goes on: a new Part's, one the plan adds, or one it has. */
export const ON = {
  new: {
    partSubjectId: NEW_PART,
    part: null,
    manufacturerPart: { operationKey: logicalEffectKey(NEW_PART, 'manufacturer') },
  },
  added: {
    partSubjectId: added.partSubjectId,
    part: EXISTING_PART,
    manufacturerPart: { operationKey: existingPartChangeKey(added) },
  },
  held: {
    partSubjectId: id(405),
    part: EXISTING_PART,
    manufacturerPart: { pk: HELD_MAKER_PART },
  },
} as const
export type DatasheetOn = keyof typeof ON

/** The datasheet of `version`, and the whole book beside it when it is pages of one. */
export function placed(on: DatasheetOn, version = PAGES, book = BOOK) {
  const items: ManufacturerDatasheet[] = [{ ...ON[on], document: 'datasheet', version }]
  if (version.kind === 'derived' && book !== LARGE_BOOK) {
    items.push({ ...ON[on], document: 'full_document', version: book })
  }
  return items
}

/** What builds a `/5` plan with `version` on a manufacturer part, and on the Part if it is new. */
export function datasheetPlanInput(
  on: DatasheetOn,
  version: MediaPlanEvidence = PAGES,
  prior: PartBinding['prior'] = null,
  book: MediaPlanEvidence = BOOK,
): StageEffectsPlanInput {
  const files = {
    evidence: [book, PAGES],
    manufacturerDatasheets: prior ? [] : placed(on, version, book),
  }
  if (on !== 'new') {
    return { ...changesPlanInput(on === 'added' ? [added] : []), ...files }
  }
  const binding = part(NEW_PART, 'New Part', prior)
  const partOperationKey = prior ? null : logicalEffectKey(NEW_PART, 'create_part')
  const destination = {
    partSubjectId: NEW_PART,
    destinationKey: partDestinationKey(NEW_PART, null, binding),
    part: prior?.pk ?? null,
    partOperationKey,
    prior: null,
  }
  const whole = {
    ...destination,
    artifactKey: fullDocumentArtifactKey(id(301)),
    version: BOOK,
    comment: FULL_DATASHEET_COMMENT,
  }
  return {
    ...SCOPE,
    ...files,
    parts: [binding],
    partAttachments: [
      { ...destination, artifactKey: id(301), version, comment: DATASHEET_COMMENT },
      ...(version.kind === 'derived' && book !== LARGE_BOOK ? [whole] : []),
    ],
    locations: [],
    companies: [],
    operations: [
      {
        operationKey: id(101),
        contributionKey: id(201),
        part: prior?.pk ?? null,
        partOperationKey,
        location: '43',
        locationOperationKey: null,
        quantity: '1',
        barcode: contributionBarcode(SOURCE, id(201)),
      },
    ],
    attachments: [],
    partImages: [],
    gapsFills: [],
  }
}

export function datasheetPlan(...input: Parameters<typeof datasheetPlanInput>) {
  return buildRealServerPlan(datasheetPlanInput(...input), 'owned-fake-effects/5')
}

/** The steps' keys, the datasheet's first. */
export const placedKeys = (...given: Parameters<typeof placed>) =>
  placed(...given).map(manufacturerDatasheetKey)
