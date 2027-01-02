import { canonical } from '@invimport/contracts/json'
import { FULL_DATASHEET_COMMENT, overInvenTreeLimit } from '@invimport/contracts/media'
import { validateEvidence, type MediaPlanEvidence } from '#/execution/media-plan.ts'
import { id, pk } from '#/execution/plan.ts'
import { DATASHEET_COMMENT } from '#/inventory/datasheet.ts'
import { referenceInput, type CatalogueTarget } from './catalogue-plan.ts'
import { logicalEffectKey, planRecord } from './effects-keys.ts'
import type { EffectOperation, PartBinding } from './effects-plan.ts'
import { existingPartChangeKey, type ExistingPartChange } from './existing-part-changes.ts'

/** The PDF kept as the datasheet, or the whole document it was cut from. */
type DatasheetDocument = 'datasheet' | 'full_document'

/** `/5`'s datasheet on a manufacturer part, beside the one its Part gets. */
export interface ManufacturerDatasheet {
  partSubjectId: string
  /** The existing Part the manufacturer part is of; null for a Part this plan creates. */
  part: string | null
  /** One InvenTree has, or the step of this plan that adds it. */
  manufacturerPart: CatalogueTarget
  document: DatasheetDocument
  version: MediaPlanEvidence
}

/** Ten stock lines have ten manufacturer parts at most, each with up to two files. */
const MAX_MANUFACTURER_DATASHEETS = 20

/**
 * What becomes of the document a datasheet was cut from: it goes beside the pages, or stays out
 * when InvenTree would refuse its size. A datasheet that is a whole PDF has none.
 */
export function wholeDocument(
  datasheet: Pick<MediaPlanEvidence, 'kind' | 'originalVersionId'> & { mediaType: string },
  evidence: Iterable<Pick<MediaPlanEvidence, 'versionId' | 'byteSize'>>,
): 'none' | 'beside' | 'too_large' {
  if (datasheet.mediaType !== 'application/pdf' || datasheet.kind !== 'derived') {
    return 'none'
  }
  const whole = [...evidence].find((item) => item.versionId === datasheet.originalVersionId)
  if (!whole) {
    throw new Error('media_original_authority_missing')
  }
  return overInvenTreeLimit(whole.byteSize) ? 'too_large' : 'beside'
}

export function datasheetComment(document: DatasheetDocument) {
  return document === 'datasheet' ? DATASHEET_COMMENT : FULL_DATASHEET_COMMENT
}

/** Also the file's artifact key: each step uploads one file, once. */
export function manufacturerDatasheetKey(item: ManufacturerDatasheet) {
  const { manufacturerPart, document, version } = item
  return logicalEffectKey(
    item.partSubjectId,
    'manufacturer_datasheet',
    canonical({ manufacturerPart, document, versionId: version.versionId }),
  )
}

/** Each waits for its manufacturer part, and a whole document for the pages cut from it. */
export function manufacturerDatasheetEffects(
  items: readonly ManufacturerDatasheet[],
): EffectOperation[] {
  return items.map((item, index) => {
    const { manufacturerPart, document, version, partSubjectId } = item
    const pages = document === 'full_document' ? items[index - 1] : undefined
    return {
      operationKey: manufacturerDatasheetKey(item),
      partSubjectId,
      kind: 'manufacturer_datasheet',
      dependencies: [
        ...('operationKey' in manufacturerPart ? [manufacturerPart.operationKey] : []),
        ...(pages ? [manufacturerDatasheetKey(pages)] : []),
      ],
      input: {
        ...referenceInput('manufacturer_part', manufacturerPart),
        comment: datasheetComment(document),
        version_id: version.versionId,
        blob_sha256: version.blobDigest,
        byte_size: version.byteSize,
        media_type: version.mediaType,
      },
    }
  })
}

function invalid(): never {
  throw new Error('invalid_manufacturer_datasheet')
}

interface DatasheetContext {
  versions: ReadonlyMap<string, MediaPlanEvidence>
  parts: readonly PartBinding[]
  operations: readonly { part: string | null }[]
  changes: readonly ExistingPartChange[]
}

/** The step that adds the manufacturer part must be this plan's, for the same Part. */
function checkTarget(
  item: Record<string, unknown>,
  { parts, operations, changes }: DatasheetContext,
) {
  const target = item.manufacturerPart
  if (item.part === null) {
    const { operationKey } = planRecord(target, ['operationKey'])
    const made = parts.some(
      ({ subjectId, spec, prior }) =>
        subjectId === item.partSubjectId &&
        !prior &&
        spec.manufacturer &&
        operationKey === logicalEffectKey(subjectId, 'manufacturer'),
    )
    return made || invalid()
  }
  pk(item.part)
  if (!operations.some(({ part }) => part === item.part)) {
    invalid()
  }
  if (target && typeof target === 'object' && 'pk' in target) {
    return pk(planRecord(target, ['pk']).pk)
  }
  const { operationKey } = planRecord(target, ['operationKey'])
  const added = changes.some(
    (change) =>
      change.kind === 'add_manufacturer_part' &&
      change.part === item.part &&
      existingPartChangeKey(change) === operationKey,
  )
  return added || invalid()
}

/** Refuses a target not in the plan, a second datasheet on one, and a whole document left out or added. */
export function decodeManufacturerDatasheets(
  value: unknown,
  context: DatasheetContext,
): ManufacturerDatasheet[] {
  if (!Array.isArray(value) || value.length > MAX_MANUFACTURER_DATASHEETS) {
    throw new Error('invalid_effects_scope')
  }
  const items = value.map((entry) => {
    const item = planRecord(entry, [
      'partSubjectId',
      'part',
      'manufacturerPart',
      'document',
      'version',
    ])
    id(item.partSubjectId)
    checkTarget(item, context)
    const version = validateEvidence(item.version)
    const held = context.versions.get(version.versionId)
    if (
      !held ||
      canonical(held) !== canonical(version) ||
      version.mediaType !== 'application/pdf'
    ) {
      invalid()
    }
    return item as unknown as ManufacturerDatasheet
  })
  const targets = new Set<string>()
  for (const [index, item] of items.entries()) {
    const target = canonical(item.manufacturerPart)
    const next = items[index + 1]
    if (item.document === 'datasheet') {
      const beside = wholeDocument(item.version, context.versions.values()) === 'beside'
      if (targets.has(target) || beside !== (next?.document === 'full_document')) {
        invalid()
      }
      targets.add(target)
      continue
    }
    const pages = items[index - 1]
    const besidePages =
      item.document === 'full_document' &&
      pages?.document === 'datasheet' &&
      pages.partSubjectId === item.partSubjectId &&
      pages.part === item.part &&
      canonical(pages.manufacturerPart) === target &&
      pages.version.originalVersionId === item.version.versionId
    if (!besidePages) {
      invalid()
    }
  }
  return items
}
