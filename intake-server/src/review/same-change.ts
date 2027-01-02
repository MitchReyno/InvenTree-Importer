import { isPlaceholderSku } from '@invimport/contracts'
import { canonical } from '@invimport/contracts/json'
import { partTransferKey } from '#/execution/attachments/part-attachment-plan.ts'
import {
  draftCreateKey,
  planDrafts,
  plannedReference,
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
import { orderCreateKey } from '#/execution/effects/order-steps.ts'
import { placeholderKey } from '#/execution/effects/purchase-order-plan.ts'
import { gapsFillKey, partImageKey } from '#/execution/effects/stage-effects-scope.ts'
import { datasheetStep } from '#/execution/effects/state-rules.ts'
import { stockAttachmentKey } from '#/execution/effects/stock-steps.ts'

/** A record by its InvenTree number, once it has one, and by the draft or step that makes it. */
export interface RecordRef {
  pk: string | null
  draft: string | null
}

/** Which lots asked for a step: every one it was planned for, or only those that chose this. */
export type OneWant =
  | { by: 'lots' }
  | { by: 'value'; part: string; template: string; value: string }
  | {
      by: 'company'
      part: string
      role: 'manufacturer' | 'supplier'
      company: RecordRef
      number: string
    }
  /** The image each lot chooses for its Part. */
  | { by: 'image'; versionId: string }
  /** A photo among those the lot chose for its stock. */
  | { by: 'photo'; digest: string }
  /**
   * The one file chosen for a Part of the batch, or for the lot itself when that is null.
   * `brought` is for a whole document, sent beside what was cut from it.
   */
  | {
      by: 'file'
      partSubjectId: string | null
      /** The Part's number in InvenTree, once it has one. */
      part: string | null
      digest: string
      sentAs: 'chosen' | 'brought' | 'either'
    }
  /** Any manufacturer part on a Part. Which one a record already in InvenTree is isn't planned. */
  | { by: 'maker'; part: string }
  /** No manufacturer part on a Part, so its supplier part is added without one. */
  | { by: 'no_maker'; part: string }
  /** A field of a new Part. A lot that uses the Part once InvenTree has it chooses anew there. */
  | { by: 'field'; part: string | null; there: OneWant }

/** What a lot has to have chosen to want a step: one thing, every one of some, or any of them. */
export type Want = OneWant | { by: 'all' | 'any'; wants: OneWant[] }

interface Write {
  /** The place on those records, which holds one value at a time: a parameter, a role, a file. */
  place: string
  on: RecordRef[]
  value: string
}

/** What a step writes, the records it writes it on or names, and which lots want it. */
export interface PlannedWrite extends Write {
  want: Want
  /** What a lot has to have chosen for a round to send it, where that is more than wanting it. */
  sentFor?: Want
  /** What a round writes in its place for a lot that uses the new Part once it is made. */
  onceMade?: Write
}

type SupplierChange = Extract<CompanyPartAddition, { kind: 'add_supplier_part' }>

type States = readonly Pick<SupportedState, 'operationKey' | 'certainty' | 'remotePks'>[]
export type StepKind = EffectKind | 'create_stock'

/**
 * The records that drafts, new Parts and manufacturer parts became in any round, by draft, by the
 * batch's Part and by `makerName`. A later plan names these only by their number.
 */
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

const sameWrite = (left: Write, right: Write) =>
  left.place === right.place &&
  left.value === right.value &&
  left.on.length === right.on.length &&
  left.on.every((record, index) => sameRecord(record, right.on[index]!))

/**
 * Whether a later step is the same change: it would write the same thing to the same place. Nothing
 * is normalised. A value is sent only as it was approved, so `1%` and `1 %` are two changes.
 */
export function sameChange(earlier: PlannedWrite, later: PlannedWrite) {
  return (
    sameWrite(earlier, later) || Boolean(earlier.onceMade && sameWrite(earlier.onceMade, later))
  )
}

function madePk(states: States, operationKey: string) {
  const made = states.find((state) => state.operationKey === operationKey)
  return made?.certainty === 'confirmed' && made.remotePks.length === 1 ? made.remotePks[0]! : null
}

/** An existing Part by its number, or a Part of the plan by its draft and the number it got. */
function partRef({ plan, states, made }: Planned, pk: string | null, subject: string): RecordRef {
  if (pk !== null) {
    return { pk, draft: null }
  }
  const prior = plan.parts.find((part) => part.subjectId === subject)?.prior?.pk
  return {
    pk:
      prior ??
      madePk(states, logicalEffectKey(subject, 'create_part')) ??
      made.get(subject) ??
      null,
    draft: subject,
  }
}

/** A company or template the plan names, new or not, by the record its draft became in any round. */
function catalogueRef({ plan, states, made }: Planned, company: CatalogueRef): RecordRef {
  if ('pk' in company) {
    return { pk: company.pk, draft: null }
  }
  const drafts = [...(plan.catalogue ?? []), ...plan.companies]
  const binding = drafts.find(({ draftId }) => draftId === company.draftId)
  const pk = binding && (binding.prior?.pk ?? madePk(states, draftCreateKey(binding)))
  return { pk: pk ?? made.get(company.draftId) ?? null, draft: company.draftId }
}

const nameOf = ({ pk, draft }: RecordRef) => (pk === null ? { draft } : { pk })

/** A manufacturer part a plan makes: on which Part, of which company and with what number. */
interface PlannedMaker {
  operationKey: string
  part: RecordRef
  company: CatalogueRef
  mpn: string
}

/** Every manufacturer part a plan makes, with a new Part or on one InvenTree has. */
function plannedMakers(planned: Planned): PlannedMaker[] {
  const { parts, existingPartChanges = [] } = planned.plan
  const withParts = parts.flatMap(({ subjectId, spec }) => {
    const company = plannedReference(spec.manufacturer?.company ?? null)
    return company
      ? {
          operationKey: logicalEffectKey(subjectId, 'manufacturer'),
          part: partRef(planned, null, subjectId),
          company,
          mpn: spec.manufacturer!.mpn,
        }
      : []
  })
  const added = existingPartChanges.flatMap((change) =>
    change.kind === 'add_manufacturer_part'
      ? {
          operationKey: existingPartChangeKey(change),
          part: partRef(planned, change.part, change.partSubjectId),
          company: change.company,
          mpn: change.mpn,
        }
      : [],
  )
  return [...withParts, ...added]
}

/** What a manufacturer part is called until InvenTree numbers it, whichever way a plan makes it. */
const makerName = (planned: Planned, { part, company, mpn }: PlannedMaker) =>
  canonical([nameOf(part), nameOf(catalogueRef(planned, company)), mpn])

/** The records made by these rounds, added to what drafts became. */
export function madeBy(
  rounds: readonly Pick<Planned, 'plan' | 'states'>[],
  drafts: MadeDrafts,
): MadeDrafts {
  const made = new Map(drafts)
  for (const { plan, states } of rounds) {
    for (const { subjectId, prior } of plan.parts) {
      const pk = prior?.pk ?? madePk(states, logicalEffectKey(subjectId, 'create_part'))
      if (pk) {
        made.set(subjectId, pk)
      }
    }
    // A round that makes a manufacturer part knows its Part's number, its own or an earlier round's.
    const planned = { plan, states, made }
    for (const maker of plannedMakers(planned)) {
      const pk = madePk(states, maker.operationKey)
      if (pk) {
        made.set(makerName(planned, maker), pk)
      }
    }
  }
  return made
}

/**
 * A round's states, each create it never made counted as made where another round has made that
 * record. `made` also has the stock item of each lot another round added.
 */
export function madeAnywhere(
  plan: EffectsPlan,
  states: readonly SupportedState[],
  made: MadeDrafts,
): SupportedState[] {
  const planned = { plan, states, made }
  const order = plan.purchaseOrder
  const numbers = new Map([
    ...(order ? [[orderCreateKey(plan), made.get(order.draftId)] as const] : []),
    ...plan.operations.map(({ operationKey: lot }) => [lot, made.get(lot)] as const),
    ...plan.parts.map(
      ({ subjectId }) => [logicalEffectKey(subjectId, 'create_part'), made.get(subjectId)] as const,
    ),
    ...planDrafts(plan).map((draft) => [draftCreateKey(draft), made.get(draft.draftId)] as const),
    ...plannedMakers(planned).map(
      (maker) => [maker.operationKey, made.get(makerName(planned, maker))] as const,
    ),
  ])
  return states.map((state) => {
    const pk = numbers.get(state.operationKey)
    return pk && state.certainty === 'none'
      ? { ...state, certainty: 'confirmed', remotePks: [pk] }
      : state
  })
}

/** A manufacturer part: one InvenTree has, or what the step that adds it is to add. */
function makerRef(planned: Planned, target: CatalogueTarget): RecordRef {
  if ('pk' in target) {
    return { pk: target.pk, draft: null }
  }
  const pk = madePk(planned.states, target.operationKey)
  const maker = plannedMakers(planned).find((item) => item.operationKey === target.operationKey)
  const draft = maker ? makerName(planned, maker) : null
  return { pk: pk ?? (draft && planned.made.get(draft)) ?? null, draft }
}

/** The lots that chose a company part: its role, company and number. */
function companyWant(planned: Planned, change: CompanyPartAddition): OneWant {
  const isMaker = change.kind === 'add_manufacturer_part'
  return {
    by: 'company',
    part: change.part,
    role: isMaker ? 'manufacturer' : 'supplier',
    company: catalogueRef(planned, isMaker ? change.company : supplierRef(change)),
    number: isMaker ? change.mpn : change.sku,
  }
}

/** What a lot chose as the manufacturer part of a supplier part, for a round to add that one. */
function supplierMakerWant(planned: Planned, { part, manufacturerPart }: SupplierChange): OneWant {
  if (!manufacturerPart) {
    return { by: 'no_maker', part }
  }
  const added =
    'operationKey' in manufacturerPart &&
    planned.plan.existingPartChanges?.find(
      (item) =>
        item.kind === 'add_manufacturer_part' &&
        existingPartChangeKey(item) === manufacturerPart.operationKey,
    )
  return added ? companyWant(planned, added as CompanyPartAddition) : { by: 'maker', part }
}

const LOTS = { by: 'lots' as const }

/** Steps whose key names all they write: a draft's record or a lot's own. */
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

/** A file is a place of its own, since a Part holds any number of them. */
const fileOn = (part: RecordRef, digest: string): Write => ({
  place: `attachment:${digest}`,
  on: [part],
  value: '',
})

/** A new Part's field, by the Part alone, and what a lot that uses the made Part chose for it. */
function newPartField(field: string, on: RecordRef[], there: OneWant, onceMade?: Write) {
  const want = { by: 'field' as const, part: on[0]!.pk, there }
  return { place: `new_part:${field}`, on, value: '', want, ...(onceMade ? { onceMade } : {}) }
}

/** The lots that, using a Part once it is made, chose a company part it was to have. */
function companyThere(
  part: RecordRef,
  role: 'manufacturer' | 'supplier',
  company: RecordRef,
  number: string,
): OneWant {
  return part.pk === null ? { by: 'lots' } : { by: 'company', part: part.pk, role, company, number }
}

/** The lots that, using a Part once it is made, chose the manufacturer part it was to have. */
function newMakerThere(planned: Planned, subjectId: string): OneWant | null {
  const maker = planned.plan.parts.find((item) => item.subjectId === subjectId)?.spec.manufacturer
  const company = maker && plannedReference(maker.company)
  return company
    ? companyThere(
        partRef(planned, null, subjectId),
        'manufacturer',
        catalogueRef(planned, company),
        maker.mpn,
      )
    : null
}

/**
 * A supplier part the app makes up so that lots can go on an order. No lot chooses one, and its
 * number identifies nothing, so any of the same Part and supplier will do.
 */
const placeholderWrite = (part: RecordRef, supplier: RecordRef): PlannedWrite => ({
  place: 'placeholder_supplier_part',
  on: [part, supplier],
  value: '',
  want: LOTS,
})

/** The made-up supplier part a new Part is to have, which its key tells from the Part's own. */
function newPlaceholder(planned: Planned, operationKey: string): PlannedWrite | null {
  const order = planned.plan.purchaseOrder
  const made = order?.placeholders.find((item) => placeholderKey(item.subjectId) === operationKey)
  return order && made
    ? placeholderWrite(
        partRef(planned, null, made.subjectId),
        catalogueRef(planned, order.spec.supplier),
      )
    : null
}

/** A manufacturer or supplier part a new Part is to have. */
function newCompanyPart(
  planned: Planned,
  role: 'manufacturer' | 'supplier',
  operationKey: string,
): PlannedWrite | null {
  const binding = planned.plan.parts.find(
    ({ subjectId }) => logicalEffectKey(subjectId, role) === operationKey,
  )
  const spec = binding?.spec[role]
  const reference = spec && plannedReference(spec.company)
  if (!reference) {
    return null
  }
  const part = partRef(planned, null, binding.subjectId)
  const company = catalogueRef(planned, reference)
  const number = 'mpn' in spec ? spec.mpn : spec.sku
  const there = companyThere(part, role, company, number)
  const on = [part, company]
  if (role === 'supplier' && newMakerThere(planned, binding.subjectId)) {
    // It is made as the supplier part of the manufacturer part the Part is to have.
    const makerKey = logicalEffectKey(binding.subjectId, 'manufacturer')
    on.push(makerRef(planned, { operationKey: makerKey }))
  }
  return newPartField(role, [part], there, { place: `${role}_part`, on, value: number })
}

/**
 * What a step writes and where. It is the one answer to whether two rounds' steps are the same
 * change, and to which lots want one (`wantedBy`). Null when the plan doesn't say.
 *
 * A file is its bytes, as preparation has it: another upload of the same one is the same file. Only
 * a Part's image is its version, since preparation takes two crops for two images.
 *
 * A new Part has one draft, so its fields are named without their values: an edited one replaces
 * what was there. They go again with the Part, or as `onceMade` by a lot that uses it once made.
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
        const company = catalogueRef(planned, change.company)
        const want = companyWant(planned, change)
        return { place: 'manufacturer_part', on: [part, company], value: change.mpn, want }
      }
      const supplier = catalogueRef(planned, supplierRef(change))
      if (isPlaceholderSku(change.sku)) {
        return placeholderWrite(part, supplier)
      }
      const maker = change.manufacturerPart && makerRef(planned, change.manufacturerPart)
      const want = companyWant(planned, change)
      return {
        place: 'supplier_part',
        on: [part, supplier, ...(maker ? [maker] : [])],
        value: change.sku,
        want,
        sentFor: { by: 'all', wants: [want, supplierMakerWant(planned, change)] },
      }
    }
    case 'manufacturer':
      return newCompanyPart(planned, kind, operationKey)
    case 'supplier':
      return newCompanyPart(planned, kind, operationKey) ?? newPlaceholder(planned, operationKey)
    case 'parameter': {
      for (const { subjectId, spec } of plan.parts) {
        for (const { template, value } of spec.parameters) {
          const reference = plannedReference(template)!
          const named = 'pk' in reference ? reference.pk : reference.draftId
          if (logicalEffectKey(subjectId, 'parameter', named) === operationKey) {
            const part = partRef(planned, null, subjectId)
            const held = catalogueRef(planned, reference)
            if (part.pk === null || held.pk === null) {
              return newPartField(kind, [part, held], LOTS)
            }
            const field = { part: part.pk, template: held.pk, value }
            const write = parameterWrite(part, field)
            const there = { by: 'value' as const, ...field }
            return newPartField(kind, [part, held], there, write)
          }
        }
      }
      return null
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
      const { partSubjectId } = fill
      const want = {
        by: 'file' as const,
        partSubjectId,
        part: part.pk,
        digest,
        sentAs: 'chosen' as const,
      }
      // Preparation sends one copy of a file to a Part, whether as its datasheet or as a file.
      return { ...fileOn(part, digest), want }
    }
    case 'part_image': {
      const image = plan.partImages.find((item) => partImageKey(item) === operationKey)
      if (!image) {
        return null
      }
      const part = partRef(planned, image.part, image.partSubjectId)
      const { versionId } = image.version
      const want = { by: 'image' as const, versionId }
      return { place: 'image', on: [part], value: versionId, want }
    }
    case 'part_attachment': {
      const file = plan.partAttachments.find((item) => partTransferKey(item) === operationKey)
      if (!file) {
        return null
      }
      const part = partRef(planned, file.part, file.partSubjectId)
      const { blobDigest: digest } = file.version
      const { partSubjectId } = file
      // Only a new Part's PDF has a comment, and only that one takes its whole document along.
      const sentAs = file.comment ? 'either' : 'chosen'
      const want = { by: 'file', partSubjectId, part: part.pk, digest, sentAs } as const
      // A Part InvenTree has gets only the file itself.
      return { ...fileOn(part, digest), want, sentFor: { ...want, sentAs: 'chosen' } }
    }
    case 'manufacturer_datasheet': {
      const sheet = datasheetStep(plan, { kind, operationKey })
      if (!sheet) {
        return null
      }
      const part = partRef(planned, sheet.part, sheet.partSubjectId)
      const on = [part, makerRef(planned, sheet.manufacturerPart)]
      const maker = plan.existingPartChanges?.find(
        (item) =>
          item.kind === 'add_manufacturer_part' &&
          'operationKey' in sheet.manufacturerPart &&
          existingPartChangeKey(item) === sheet.manufacturerPart.operationKey,
      )
      const { blobDigest: digest } = sheet.version
      const { partSubjectId } = sheet
      const sentAs = sheet.document === 'full_document' ? 'brought' : 'chosen'
      const file = { by: 'file', partSubjectId, part: part.pk, digest, sentAs } as const
      const wants: OneWant[] = [file]
      if (maker) {
        wants.push(companyWant(planned, maker as CompanyPartAddition))
      } else if (sheet.part !== null) {
        wants.push({ by: 'maker', part: sheet.part })
      }
      const place = { place: sheet.document, on, value: digest }
      const there = sheet.part === null ? newMakerThere(planned, partSubjectId) : null
      if (!there) {
        return { ...place, want: { by: 'all', wants } }
      }
      return {
        ...place,
        want: { by: 'all', wants: [...wants, { by: 'field', part: part.pk, there }] },
      }
    }
    case 'stock_attachment': {
      const file = plan.attachments.find(
        ({ artifactKey }) => stockAttachmentKey(artifactKey) === operationKey,
      )
      if (!file) {
        return null
      }
      const { stockOperationKey: lotId, blobDigest: digest } = file
      // A file chosen both ways is attached once, so either keeps it wanted.
      const wants: OneWant[] = [
        { by: 'file', partSubjectId: null, part: null, digest, sentAs: 'chosen' },
        { by: 'photo', digest },
      ]
      return { ...byKey(canonical(['stock', lotId, digest])), want: { by: 'any', wants } }
    }
    case 'create_order_line':
      // Its key names only the lot, which another order can have a line for.
      return byKey(canonical(['order_line', plan.purchaseOrder?.draftId ?? null, operationKey]))
    case 'create_stock':
    case 'link_stock_barcode':
    case 'stock_tags':
    case 'stock_note':
    case 'create_part':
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
