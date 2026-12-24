import type { PreparationNodeDto } from '@invimport/contracts'
import type { CatalogueRef } from '#/execution/effects/catalogue-plan.ts'
import {
  existingPartChangeKey,
  type ExistingPartChange,
} from '#/execution/effects/existing-part-changes.ts'

type Change = NonNullable<PreparationNodeDto['changes']>[number]

/** A change's own row, and what its Part gains when the row is a new record. */
export interface ChangeNode {
  part: string
  node: Pick<PreparationNodeDto, 'key' | 'kind' | 'label' | 'state' | 'part_subject_id'> & {
    changes?: Change[]
  }
  gains: { field: string; after: string } | null
}

/** Names a plan keeps only as PKs, or as a draft. */
export interface ChangeNames {
  template: (pk: string) => string
  company: (company: CatalogueRef) => string
}

/** Where a change's effect is shown, by the effect's own key. */
export const changeNodeKey = (operationKey: string) => `existing_part:${operationKey}`

/** One row for each change to an existing Part: its old and new value, or the record it adds. */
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
      const label = `${field}: ${change.value}`
      const changed = { field, before: change.expected.data, after: change.value }
      return {
        part,
        node: { ...owned, kind: 'parameter', label, state: 'update', changes: [changed] },
        gains: null,
      }
    }
    const [kind, field, after] =
      change.kind === 'add_manufacturer_part'
        ? ([
            'manufacturer_part',
            'Manufacturer part',
            `${change.mpn} · ${names.company(change.company)}`,
          ] as const)
        : ([
            'supplier_part',
            'Supplier part',
            `${change.sku} · ${names.company({ pk: change.supplier })}`,
          ] as const)
    return { part, node: { ...owned, kind, label: after, state: 'new' }, gains: { field, after } }
  })
}
