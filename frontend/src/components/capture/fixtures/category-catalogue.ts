import type { CaptureSnapshotDto, CatalogueRecordDto } from '@invimport/contracts'
import { recordCatalogue } from './record-catalogue'

type Category = Extract<CatalogueRecordDto, { kind: 'category' }>

export function category(pk: string, path: string, structural = false): Category {
  const name = path.split('/').at(-1)!
  return { kind: 'category', pk, name, description: '', path, parent_pk: null, structural }
}

/** InvenTree's categories as the server's catalogue routes answer them. */
export const categoryCatalogue = (
  categories: readonly Category[],
  batch: Pick<CaptureSnapshotDto, 'id' | 'target_context_id'>,
) => recordCatalogue(categories, batch)
