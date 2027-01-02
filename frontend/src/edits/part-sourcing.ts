import {
  specReferenceLabel,
  type CapturePartSpecDto,
  type CaptureSnapshotDto,
  type ManufacturerReferenceDto,
  type SupplierReferenceDto,
} from '@invimport/contracts'
import type { CompanyReference } from '#/records/company-choices'
import { specOf } from '#/records/model'
import type { SharedChange } from './kinds'
import type { SavedValue } from './saved-value'

/** A company and a Part's number at it, which the server compares as one. */
export type Sourcing = { company: CompanyReference | null; code: string }

type Role = 'manufacturer' | 'supplier'

export const NO_SOURCING: Sourcing = { company: null, code: '' }

/** What a new Part has in one role. */
export function sourcingOf(spec: CapturePartSpecDto, role: Role): Sourcing {
  if (role === 'manufacturer') {
    return spec.manufacturer
      ? { company: spec.manufacturer.company, code: spec.manufacturer.mpn }
      : NO_SOURCING
  }
  return spec.supplier ? { company: spec.supplier.company, code: spec.supplier.sku } : NO_SOURCING
}

/** Sets a Part's company and number. The casts hold because each role's companies are its own. */
export function sourcingChange(
  partId: string,
  role: Role,
  value: Sourcing,
  base: Sourcing,
): SharedChange {
  if (role === 'manufacturer') {
    const part = ({ company, code }: Sourcing) => ({
      company: company as ManufacturerReferenceDto,
      mpn: code,
    })

    return {
      kind: 'record',
      target: { kind: 'manufacturer_part', part_subject_id: partId },
      operation: { op: 'set_mpn', ...part(value), base: base.company && part(base) },
    }
  }

  const part = ({ company, code }: Sourcing) => ({
    company: company as SupplierReferenceDto,
    sku: code,
  })

  return {
    kind: 'record',
    target: { kind: 'supplier_part', part_subject_id: partId },
    operation: { op: 'set_sku', ...part(value), base: base.company && part(base) },
  }
}

/** A company and number as the operator reads them. */
export function sourcingText(batch: CaptureSnapshotDto, role: Role, { company, code }: Sourcing) {
  return company
    ? `${specReferenceLabel(batch, company) ?? `a ${role} no longer in this batch`}, ${code}`
    : 'empty'
}

/** A Part's manufacturer and MPN, or its supplier and SKU. */
export const partSourcing = (partId: string, role: Role): SavedValue<Sourcing> => ({
  key: `part-${role}:${partId}`,
  label: role === 'manufacturer' ? 'Manufacturer and MPN' : 'Supplier and SKU',
  read: (batch) => {
    const spec = specOf(batch, partId)
    return spec ? sourcingOf(spec, role) : undefined
  },
  text: ({ code }) => code,
  parse: (text, { company }) => ({ company, code: text.trim() }),
  change: (value, base) => sourcingChange(partId, role, value, base),
})

/**
 * The same value as the form of a proposed company sets it, with the number proposed. It is an edit
 * of its own, so a company picked there isn't shown with the number typed on the Part.
 */
export const proposedSourcing = (partId: string, role: Role): SavedValue<Sourcing> => ({
  ...partSourcing(partId, role),
  key: `proposed-${role}:${partId}`,
})
