import type { CapturePartSpecDto } from '@invimport/contracts'
import {
  logicalEffectKey,
  partSpecDigest,
  recordSpecDigest,
  type CompanyBinding,
  type RecordPrior,
} from '#/execution/effects/effects-plan.ts'
import { buildRealServerPlan } from '#/execution/effects/stage-effects-plan.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import { EXISTING_PART, id, part, SCOPE, SOURCE } from './effects-run-plan.ts'

const spec = { name: 'Rockby', description: 'Surplus parts', isManufacturer: false, logo: null }

/** One of a batch's new suppliers, as a plan names it. */
export const SUPPLIER = { draftId: id(810), spec }

export function supplierBinding(fields: Partial<CompanyBinding> = {}): CompanyBinding {
  const binding = { ...SUPPLIER, prior: null, ...fields }
  return { ...binding, specDigest: recordSpecDigest(binding.spec) }
}

/** A Part whose records all exist but its supplier, which is the batch's new one. */
export function suppliedSpec(draftId = SUPPLIER.draftId): CapturePartSpecDto {
  const existing = part(id(401), 'New Part', null).spec
  const company = { draft_id: draftId, kind: 'company' as const }
  return { ...existing, supplier: { company, sku: 'SKU-1' } }
}

/**
 * A `/5` plan of a Part supplied by the new supplier, a stock line on it, and another line on a Part
 * InvenTree already has. Only the Part names the supplier unless `fields` says otherwise.
 */
export function suppliedPlan(
  fields: Partial<CompanyBinding> = { onlyForParts: true },
  partPrior: RecordPrior | null = null,
) {
  const created = suppliedSpec()
  const subjectId = id(401)
  const createPart = logicalEffectKey(subjectId, 'create_part')
  const line = (n: number, on: { part: string | null; partOperationKey: string | null }) => ({
    ...on,
    operationKey: id(100 + n),
    contributionKey: id(200 + n),
    location: null,
    locationOperationKey: null,
    quantity: '2.5',
    barcode: contributionBarcode(SOURCE, id(200 + n)),
  })
  const { plan } = buildRealServerPlan(
    {
      ...SCOPE,
      parts: [{ subjectId, spec: created, specDigest: partSpecDigest(created), prior: partPrior }],
      partAttachments: [],
      locations: [],
      companies: [supplierBinding(fields)],
      catalogue: [],
      operations: [
        line(1, { part: partPrior?.pk ?? null, partOperationKey: partPrior ? null : createPart }),
        line(2, { part: EXISTING_PART, partOperationKey: null }),
      ],
      evidence: [],
      attachments: [],
      partImages: [],
      gapsFills: [],
    },
    'owned-fake-effects/5',
  )
  const keys = {
    createCompany: logicalEffectKey(SUPPLIER.draftId, 'create_company'),
    createPart,
    supplier: logicalEffectKey(subjectId, 'supplier'),
    stock: id(101),
    otherStock: id(102),
  }
  return { plan, keys }
}

/** A save of a batch's settings that chooses the first of `suppliers`, each an ID, a name and its text. */
export function supplierSettings(
  suppliers: readonly { draft_id: string; name: string; description?: string }[],
  chosen = suppliers[0],
) {
  return {
    kind: 'batch_settings' as const,
    title: 'One packet',
    default_location: { mode: 'clear' as const },
    intent: {
      supplier: {
        absent: false,
        selection: chosen
          ? { mode: 'draft' as const, draft_id: chosen.draft_id }
          : { mode: 'unset' as const },
      },
      order: { reference: { mode: 'auto' as const }, purchase_date: { mode: 'auto' as const } },
      shared_tags: { manual: [], auto: false },
    },
    notes: { batch: null, order: null },
    drafts: suppliers.map(({ draft_id, name, description = '' }) => ({
      draft_id,
      kind: 'company' as const,
      value: { name, description, also_manufacturer: false, logo: null },
    })),
  }
}
