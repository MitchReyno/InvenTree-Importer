import { canonical } from '@invimport/contracts/json'
import { FULL_DATASHEET_COMMENT } from '@invimport/contracts/media'
import {
  fullDocumentArtifactKey,
  partTransferKey,
  type PartTransfer,
} from '#/execution/attachments/part-attachment-plan.ts'
import {
  draftCreateKey,
  type CatalogueRef,
  type CatalogueTarget,
} from '#/execution/effects/catalogue-plan.ts'
import {
  logicalEffectKey,
  type EffectKind,
  type EffectsPlan,
} from '#/execution/effects/effects-plan.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import {
  existingPartChangeKey,
  supplierRef,
  type CompanyPartAddition,
} from '#/execution/effects/existing-part-changes.ts'
import { gapsFillKey, partImageKey } from '#/execution/effects/stage-effects-scope.ts'
import { datasheetStep } from '#/execution/effects/state-rules.ts'
import { stockAttachmentKey } from '#/execution/effects/stock-steps.ts'
import type { MediaPlanEvidence } from '#/execution/media-plan.ts'
import { stockImageKey } from './stage-plan.service.ts'

/** A record by its InvenTree number, once it has one, and by the draft or step that makes it. */
export interface RecordRef {
  pk: string | null
  draft: string | null
}

/** Which lots asked for a step: every one it was planned for, or only those that chose this. */
export type Want =
  | { by: 'lots' }
  | { by: 'value'; part: string; template: string; value: string }
  | {
      by: 'company'
      part: string
      role: 'manufacturer' | 'supplier'
      company: RecordRef
      number: string
    }
  /** An image each lot chooses, for its Part or for its stock. */
  | { by: 'image' | 'stock_image'; versionId: string }
  /** The one file chosen for a Part of the batch, or for the lot itself when that is null. */
  | { by: 'file'; partSubjectId: string | null; digest: string }
  /** A file for a manufacturer part the round adds: it takes both. */
  | { by: 'all'; wants: Want[] }

/** What a step writes, the records it writes it on or names, and which lots want it. */
export interface PlannedWrite {
  /** The place on those records, which holds one value at a time: a parameter, a role, a file. */
  place: string
  on: RecordRef[]
  value: string
  want: Want
}

type States = readonly Pick<SupportedState, 'operationKey' | 'certainty' | 'remotePks'>[]
export type StepKind = EffectKind | 'create_stock'

/** The records drafts became, in any round, by draft. */
export type MadeDrafts = ReadonlyMap<string, string>

export interface Planned {
  plan: EffectsPlan
  states: States
  made: MadeDrafts
}

export function sameRecord(left: RecordRef, right: RecordRef) {
  return left.pk !== null && right.pk !== null
    ? left.pk === right.pk
    : left.draft !== null && left.draft === right.draft
}

/**
 * Whether two steps are the same change: they would write the same thing to the same place. Nothing
 * is normalised. A value is sent only as it was approved, so `1%` and `1 %` are two changes.
 */
export function sameChange(left: PlannedWrite, right: PlannedWrite) {
  return (
    left.place === right.place &&
    left.value === right.value &&
    left.on.length === right.on.length &&
    left.on.every((record, index) => sameRecord(record, right.on[index]!))
  )
}

function madePk(states: States, operationKey: string) {
  const made = states.find((state) => state.operationKey === operationKey)
  return made?.certainty === 'confirmed' && made.remotePks.length === 1 ? made.remotePks[0]! : null
}

/** An existing Part by its number, or a Part of the plan by its draft and the number it got. */
function partRef({ plan, states }: Planned, pk: string | null, subject: string): RecordRef {
  if (pk !== null) {
    return { pk, draft: null }
  }
  const prior = plan.parts.find((part) => part.subjectId === subject)?.prior?.pk
  return {
    pk: prior ?? madePk(states, logicalEffectKey(subject, 'create_part')),
    draft: subject,
  }
}

/** A company the plan names, new or not, by the record its draft became in any round. */
function companyRef({ plan, states, made }: Planned, company: CatalogueRef): RecordRef {
  if ('pk' in company) {
    return { pk: company.pk, draft: null }
  }
  const drafts = [...(plan.catalogue ?? []), ...plan.companies]
  const binding = drafts.find(({ draftId }) => draftId === company.draftId)
  const pk = binding && (binding.prior?.pk ?? madePk(states, draftCreateKey(binding)))
  return { pk: pk ?? made.get(company.draftId) ?? null, draft: company.draftId }
}

function companyName(planned: Planned, company: CatalogueRef) {
  const { pk, draft } = companyRef(planned, company)
  return pk === null ? { draft } : { pk }
}

/** A manufacturer part: one InvenTree has, or what the step that adds it is to add. */
function makerRef(planned: Planned, target: CatalogueTarget): RecordRef {
  if ('pk' in target) {
    return { pk: target.pk, draft: null }
  }
  const { plan, states } = planned
  const { operationKey } = target
  const pk = madePk(states, operationKey)
  const added = plan.existingPartChanges?.find(
    (change) => existingPartChangeKey(change) === operationKey,
  )
  if (added?.kind === 'add_manufacturer_part') {
    return { pk, draft: canonical([added.part, companyName(planned, added.company), added.mpn]) }
  }
  const part = plan.parts.find(
    ({ subjectId }) => logicalEffectKey(subjectId, 'manufacturer') === operationKey,
  )
  const maker = part?.spec.manufacturer
  if (!maker) {
    return { pk, draft: null }
  }
  const { company, mpn } = maker
  const ref = 'draft_id' in company ? { draftId: company.draft_id } : { pk: company.pk }
  return { pk, draft: canonical([part.subjectId, companyName(planned, ref), mpn]) }
}

/** The lots that chose a company part: its role, company and number. */
function companyWant(planned: Planned, change: CompanyPartAddition): Want {
  const isMaker = change.kind === 'add_manufacturer_part'
  return {
    by: 'company',
    part: change.part,
    role: isMaker ? 'manufacturer' : 'supplier',
    company: companyRef(planned, isMaker ? change.company : supplierRef(change)),
    number: isMaker ? change.mpn : change.sku,
  }
}

const LOTS: Want = { by: 'lots' }

const fileWant = (
  partSubjectId: string | null,
  { blobDigest: digest }: Pick<MediaPlanEvidence, 'blobDigest'>,
): Want => ({ by: 'file', partSubjectId, digest })

/** A Part's file, or the whole document sent beside the pages chosen from it. */
function attachmentWant(plan: EffectsPlan, file: PartTransfer): Want {
  if (file.comment !== FULL_DATASHEET_COMMENT) {
    return fileWant(file.partSubjectId, file.version)
  }
  const pages = plan.partAttachments.find(
    ({ artifactKey }) => fullDocumentArtifactKey(artifactKey) === file.artifactKey,
  )
  // Pages that another Part's file already has aren't planned twice, so nothing names them.
  return pages ? fileWant(file.partSubjectId, pages.version) : LOTS
}

/** Steps whose key names all they write: a draft's record, a new Part's field or a lot's own. */
const byKey = (operationKey: string): PlannedWrite => ({
  place: operationKey,
  on: [],
  value: '',
  want: LOTS,
})

/** A Part can gain or lose its value between rounds, so filling one and changing it are the same. */
function parameterWrite(
  on: RecordRef,
  { part, template, value }: { part: string; template: string; value: string },
): PlannedWrite {
  const want = { by: 'value' as const, part, template, value }
  return { place: `parameter:${template}`, on: [on], value, want }
}

/**
 * What a step writes and where. It is the one answer to whether two rounds' steps are the same
 * change, and to which lots want one (`wantedBy`). Null when the plan doesn't say.
 *
 * A file is its bytes, as preparation has it: another upload of the same one is the same file. Only
 * a Part's image is its version, since preparation takes two crops for two images.
 *
 * A new Part has one draft, so its fields are named without their values: an edited one replaces
 * what was there, and all of them go again only with the Part.
 */
export function plannedWrite(
  planned: Planned,
  { kind, operationKey }: { kind: StepKind; operationKey: string },
): PlannedWrite | null {
  const { plan } = planned
  switch (kind) {
    case 'parameter_change':
    case 'add_manufacturer_part':
    case 'add_supplier_part': {
      const change = plan.existingPartChanges?.find(
        (item) => existingPartChangeKey(item) === operationKey,
      )
      if (!change) {
        return null
      }
      const part = partRef(planned, change.part, change.partSubjectId)
      if (change.kind === 'parameter_change') {
        return parameterWrite(part, change)
      }
      if (change.kind === 'add_manufacturer_part') {
        const company = companyRef(planned, change.company)
        const want = companyWant(planned, change)
        return { place: 'manufacturer_part', on: [part, company], value: change.mpn, want }
      }
      const supplier = companyRef(planned, supplierRef(change))
      const maker = change.manufacturerPart && makerRef(planned, change.manufacturerPart)
      return {
        place: 'supplier_part',
        on: [part, supplier, ...(maker ? [maker] : [])],
        value: change.sku,
        want: companyWant(planned, change),
      }
    }
    case 'parameter_fill': {
      const fill = plan.gapsFills.find((item) => gapsFillKey(item) === operationKey)
      if (fill?.kind !== 'parameter') {
        return null
      }
      const part = partRef(planned, fill.part, fill.partSubjectId)
      return parameterWrite(part, fill)
    }
    case 'datasheet_fill': {
      const fill = plan.gapsFills.find((item) => gapsFillKey(item) === operationKey)
      if (fill?.kind !== 'datasheet') {
        return null
      }
      const part = partRef(planned, fill.part, fill.partSubjectId)
      const { blobDigest: digest } = fill.version
      const want = { by: 'file' as const, partSubjectId: fill.partSubjectId, digest }
      return { place: 'datasheet', on: [part], value: digest, want }
    }
    case 'part_image': {
      const image = plan.partImages.find((item) => partImageKey(item) === operationKey)
      if (!image) {
        return null
      }
      const part = partRef(planned, image.part, image.partSubjectId)
      const { versionId } = image.version
      return { place: 'image', on: [part], value: versionId, want: { by: 'image', versionId } }
    }
    case 'part_attachment': {
      const file = plan.partAttachments.find((item) => partTransferKey(item) === operationKey)
      if (!file) {
        return null
      }
      const part = partRef(planned, file.part, file.partSubjectId)
      // A Part holds any number of files, so each is a place of its own.
      const place = `attachment:${file.version.blobDigest}`
      return { place, on: [part], value: '', want: attachmentWant(plan, file) }
    }
    case 'manufacturer_datasheet': {
      const sheet = datasheetStep(plan, { kind, operationKey })
      if (!sheet) {
        return null
      }
      const on = [
        partRef(planned, sheet.part, sheet.partSubjectId),
        makerRef(planned, sheet.manufacturerPart),
      ]
      const maker = plan.existingPartChanges?.find(
        (item) =>
          item.kind === 'add_manufacturer_part' &&
          'operationKey' in sheet.manufacturerPart &&
          existingPartChangeKey(item) === sheet.manufacturerPart.operationKey,
      )
      // The whole document comes straight after the pages that were chosen from it.
      const sheets = plan.manufacturerDatasheets!
      const chosen = sheet.document === 'datasheet' ? sheet : sheets[sheets.indexOf(sheet) - 1]!
      const file = fileWant(sheet.partSubjectId, chosen.version)
      const want: Want = maker
        ? { by: 'all', wants: [companyWant(planned, maker as CompanyPartAddition), file] }
        : file
      return { place: sheet.document, on, value: sheet.version.blobDigest, want }
    }
    case 'stock_attachment': {
      const file = plan.attachments.find(
        ({ artifactKey }) => stockAttachmentKey(artifactKey) === operationKey,
      )
      if (!file) {
        return null
      }
      const { stockOperationKey: lotId, versionId } = file
      const isImage = file.artifactKey === stockImageKey(lotId, versionId)
      return {
        ...byKey(canonical(['stock', lotId, file.blobDigest])),
        want: isImage ? { by: 'stock_image', versionId } : fileWant(null, file),
      }
    }
    case 'create_order_line':
      // Its key names only the lot, which another order can have a line for.
      return byKey(canonical(['order_line', plan.purchaseOrder?.draftId ?? null, operationKey]))
    case 'create_stock':
    case 'link_stock_barcode':
    case 'stock_tags':
    case 'stock_note':
    case 'create_part':
    case 'parameter':
    case 'manufacturer':
    case 'supplier':
    case 'create_location':
    case 'create_company':
    case 'create_manufacturer':
    case 'create_category':
    case 'create_template':
    case 'create_category_link':
    case 'create_order':
    case 'order_note':
    case 'issue_order':
    case 'complete_order':
      return byKey(operationKey)
  }
}

/** What each step of a plan writes, its stock lines included. */
export function plannedWrites(planned: Planned) {
  const { effects, operations } = planned.plan
  const lines = operations.map(({ operationKey }) => ({
    kind: 'create_stock' as const,
    operationKey,
  }))
  return [...effects, ...lines].flatMap((step) => plannedWrite(planned, step) ?? [])
}
