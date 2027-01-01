import type { ManualRunDto } from '@invimport/contracts'

type Unattached = NonNullable<ManualRunDto['record_files']>['unattached'][number]
export type RecordModel = Unattached['model']

/** Each kind of record as a link and a count name it, with its page in InvenTree’s web app. */
export const RECORDS: Record<RecordModel, { one: string; many: string; path: string }> = {
  part: { one: 'Part', many: 'Parts', path: 'part' },
  manufacturerpart: {
    one: 'manufacturer part',
    many: 'manufacturer parts',
    path: 'purchasing/manufacturer-part',
  },
  supplierpart: { one: 'supplier part', many: 'supplier parts', path: 'purchasing/supplier-part' },
  stockitem: { one: 'stock item', many: 'stock items', path: 'stock/item' },
  company: { one: 'company', many: 'companies', path: 'company' },
  purchaseorder: {
    one: 'purchase order',
    many: 'purchase orders',
    path: 'purchasing/purchase-order',
  },
}

/** A record's page in InvenTree, from the server's address. */
export const inventreePage = ({ model, pk }: Pick<Unattached, 'model' | 'pk'>) =>
  `web/${RECORDS[model].path}/${pk}/`

/** A record as a sentence names it, by its number. */
export const recordName = ({ model, pk }: Pick<Unattached, 'model' | 'pk'>) =>
  `${RECORDS[model].one} #${pk}`
