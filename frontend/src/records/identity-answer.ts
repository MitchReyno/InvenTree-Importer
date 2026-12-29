import type { CaptureEditDto, CapturePartSpecDto, CaptureSnapshotDto } from '@invimport/contracts'
import { severalManufacturers } from '#/capture/command-refusal'
import { categoryChoices, manufacturerNamed } from './catalogue-drafts'

type Change = CaptureEditDto['change']
type Category = CapturePartSpecDto['category']

/** What the operator answered for a lot's MPN and manufacturer, with a new Part's name and category. */
export type IdentityAnswer = {
  mpn: string
  manufacturer: string
  /** The company the operator chose, when several have that name. */
  manufacturerPk?: string
  /** For a lot with no Part, or a Part with no spec: the new Part's name and category choice. */
  name?: string
  categoryId?: string
}

/**
 * Which identity edit the lot takes: a new Part, a spec for its Part with none, or its new Part's
 * MPN. A lot mapped to an existing Part has its identity from InvenTree and takes none.
 */
export function identityAnswerKind(batch: CaptureSnapshotDto, lotId: string) {
  const lot = batch.lots.find((item) => item.id === lotId)
  const part = batch.parts.find((item) => item.id === lot?.part_subject_id)
  if (!part) {
    return 'start' as const
  }
  if (part.choice.mode === 'create') {
    return 'set_mpn' as const
  }
  return part.choice.mode === 'unset' ? ('create' as const) : undefined
}

/** Whether the lot's new Part has the MPN and manufacturer the operator gave. */
export function identityAnswered(
  batch: CaptureSnapshotDto,
  lotId: string,
  { mpn, manufacturer, manufacturerPk }: IdentityAnswer,
) {
  const lot = batch.lots.find((item) => item.id === lotId)
  const part = batch.parts.find((item) => item.id === lot?.part_subject_id)
  const saved = part?.choice.mode === 'create' ? part.choice.spec.manufacturer : null
  if (saved?.mpn !== mpn.trim()) {
    return false
  }
  const named = manufacturerNamed(batch, manufacturer.trim(), () => '', manufacturerPk)
  const wanted = 'several' in named ? named.several : [named.company]
  return wanted.some((company) =>
    'draft_id' in company
      ? 'draft_id' in saved.company && company.draft_id === saved.company.draft_id
      : 'pk' in saved.company && company.pk === saved.company.pk,
  )
}

/**
 * The edits an identity answer sends (design D6). A started Part's `set_mpn` is one edit, a draft
 * create applying it when the manufacturer is new. A Part start or create can't follow a draft in
 * one edit (a draft's `then` takes only a record change), so a new manufacturer is drafted first
 * and the start is planned again once the batch holds the draft. A `set_mpn` is made from the
 * manufacturer the Part had in `seen`, so one saved since is refused. `manufacturerName` is what the
 * server checks the company against, and null when the operator chose the company itself.
 */
export function identityAnswerEdits(
  batch: CaptureSnapshotDto,
  lotId: string,
  answer: IdentityAnswer,
  newId: () => string,
  /** The batch the operator answered on, when the edits are planned on a later one. */
  seen: CaptureSnapshotDto = batch,
): { edits: Change[]; manufacturerName: string | null } | { problem: string } {
  const mpn = answer.mpn.trim()
  const name = answer.manufacturer.trim()
  if (!mpn || !name) {
    return { problem: 'Give both the MPN and the manufacturer.' }
  }
  const lot = batch.lots.find((item) => item.id === lotId)
  if (!lot) {
    return { problem: 'This lot is no longer in the batch.' }
  }
  const kind = identityAnswerKind(batch, lotId)
  if (!kind) {
    return { problem: 'This lot’s Part is an existing InvenTree Part; change it in Review.' }
  }
  const maker = manufacturerNamed(batch, name, newId, answer.manufacturerPk)
  if ('several' in maker) {
    return {
      problem: severalManufacturers(maker.several.map(({ pk, label }) => ({ pk, name: label }))),
    }
  }
  const draft = maker.create ? [maker.create] : []
  const manufacturerName = maker.chosen ? null : name
  if (kind === 'set_mpn') {
    const part = batch.parts.find((item) => item.id === lot.part_subject_id)!
    const read = seen.parts.find((item) => item.id === part.id)?.choice
    const setMpn = {
      kind: 'record' as const,
      target: { kind: 'manufacturer_part' as const, part_subject_id: part.id },
      operation: {
        op: 'set_mpn' as const,
        company: maker.company,
        mpn,
        base: read?.mode === 'create' ? read.spec.manufacturer : null,
      },
    }
    return {
      edits: [
        maker.create?.kind === 'catalogue_draft' && maker.create.op === 'create'
          ? { ...maker.create, then: setMpn }
          : setMpn,
      ],
      manufacturerName,
    }
  }
  const category = categoryChoices(batch).find((item) => item.value === answer.categoryId)
  const partName = answer.name?.trim()
  if (!category || !partName) {
    return { problem: 'Name the new Part and choose its category.' }
  }
  const spec: CapturePartSpecDto = {
    name: partName,
    category: category.reference as Category,
    parameters: [],
    manufacturer: { company: maker.company, mpn },
    supplier: null,
    tags: [],
  }
  return {
    edits: [
      ...draft,
      kind === 'start'
        ? { kind: 'start_part', label: partName, spec, lot_ids: [lotId] }
        : { kind: 'part', id: lot.part_subject_id!, choice: { mode: 'create', spec } },
    ],
    manufacturerName,
  }
}
