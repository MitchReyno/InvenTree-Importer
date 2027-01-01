import { shownSku, type PreparationNodeDto } from '@invimport/contracts'
import { INVENTREE_UPLOAD_LIMIT } from '@invimport/contracts/media'
import type { MediaPlanEvidence } from '#/execution/media-plan.ts'
import type { CatalogueRef } from '#/execution/effects/catalogue-plan.ts'
import {
  existingPartChangeKey,
  supplierRef,
  type ExistingPartChange,
} from '#/execution/effects/existing-part-changes.ts'
import {
  datasheetComment,
  manufacturerDatasheetKey,
  wholeDocument,
  type ManufacturerDatasheet,
} from '#/execution/effects/manufacturer-datasheets.ts'

/** What the row of a datasheet says when the document it was cut from isn't sent with it. */
export function wholeLeftOut(datasheet: MediaPlanEvidence, evidence: Iterable<MediaPlanEvidence>) {
  return wholeDocument(datasheet, evidence) === 'too_large'
    ? `The whole document isn’t sent: InvenTree takes files up to ${INVENTREE_UPLOAD_LIMIT}, so it stays only in this app.`
    : null
}

/** Where a manufacturer part's datasheet is shown, by its step's own key. */
export const datasheetNodeKey = (operationKey: string) => `manufacturer_datasheet:${operationKey}`

/**
 * Each datasheet under its manufacturer part, which has its own row unless InvenTree has it
 * already. `partKey` names the row of the Part one of those is of, and `gains` is what a file
 * adds to its manufacturer part.
 */
export function manufacturerDatasheetNodes(
  datasheets: readonly ManufacturerDatasheet[],
  {
    fileName,
    partKey,
    versions,
  }: {
    fileName: (version: MediaPlanEvidence) => string
    partKey: (part: string) => string
    versions: readonly MediaPlanEvidence[]
  },
) {
  return datasheets.flatMap((item) => {
    const { manufacturerPart, part, version } = item
    const key = datasheetNodeKey(manufacturerDatasheetKey(item))
    const role = datasheetComment(item.document)
    const name = fileName(version)
    const file = {
      key,
      kind: 'attachment' as const,
      label: `${role} · ${name}`,
      state: 'new' as const,
      detail: wholeLeftOut(version, versions),
      part_subject_id: item.partSubjectId,
      gains: { field: role, after: name },
    }
    if ('operationKey' in manufacturerPart) {
      const parent = part
        ? changeNodeKey(manufacturerPart.operationKey)
        : `manufacturer_part:${item.partSubjectId}`
      return [{ ...file, parent_key: parent }]
    }
    const held = {
      key: `manufacturer_part:pk:${manufacturerPart.pk}`,
      kind: 'manufacturer_part' as const,
      label: `Manufacturer part #${manufacturerPart.pk}`,
      state: 'exists' as const,
      part_subject_id: item.partSubjectId,
      parent_key: partKey(part!),
      gains: null,
    }
    return [held, { ...file, parent_key: held.key }]
  })
}

type Change = NonNullable<PreparationNodeDto['changes']>[number]

/** A change's own row, and the Part it goes under. */
export interface ChangeNode {
  part: string
  node: Pick<PreparationNodeDto, 'key' | 'kind' | 'label' | 'state' | 'part_subject_id'> & {
    changes?: Change[]
  }
}

/** Names a plan keeps only as PKs, or as a draft. */
export interface ChangeNames {
  template: (pk: string) => string
  company: (company: CatalogueRef) => string
}

/** Where a change's effect is shown, by the effect's own key. */
export const changeNodeKey = (operationKey: string) => `existing_part:${operationKey}`

/**
 * One row for each change to an existing Part: its old and new value, or the record it adds. A new
 * company part changes nothing on the Part itself, which may have others.
 */
export function existingPartNodes(
  changes: readonly ExistingPartChange[],
  names: ChangeNames,
): ChangeNode[] {
  return changes.map((change) => {
    const { part } = change
    const owned = {
      key: changeNodeKey(existingPartChangeKey(change)),
      part_subject_id: change.partSubjectId,
    }
    if (change.kind === 'parameter_change') {
      const field = names.template(change.template)
      const changed = { field, before: change.expected.data, after: change.value }
      return {
        part,
        node: { ...owned, kind: 'parameter', label: field, state: 'update', changes: [changed] },
      }
    }
    const [kind, label] =
      change.kind === 'add_manufacturer_part'
        ? (['manufacturer_part', `${change.mpn} · ${names.company(change.company)}`] as const)
        : ([
            'supplier_part',
            `${shownSku(change.sku)} · ${names.company(supplierRef(change))}`,
          ] as const)
    return { part, node: { ...owned, kind, label, state: 'new' } }
  })
}
