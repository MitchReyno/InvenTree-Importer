import {
  MAX_MATCH_KEYS,
  companiesAgree,
  companyKey,
  companyWords,
  isDraftReference,
  isPlaceholderSku,
  partNumber,
  strongKey,
  supplierDraft,
} from '@invimport/contracts'
import type {
  CaptureSnapshotDto,
  ExamineIdentityV2Dto,
  MatchKeyDto,
  IdentifierKindDto,
  MatchNoteDto,
  ResearchIdentityV1Dto,
} from '@invimport/contracts'

/** The longest identity text Examine or a draft can give, so no key is dropped as too long. */
const KEY_MAX_CHARACTERS = 256

/** How Match compares part numbers: the contracts' rule, shared with Review's records. */
export const mpnKey = partNumber

export { companiesAgree, companyKey, companyWords, strongKey }

/**
 * The keys a remote search reads InvenTree by: every strong key, and a house or distributor
 * number alongside them, though alone it wouldn't make the lot searchable.
 */
export function searchedKeys(keys: readonly MatchKeyDto[]) {
  return keys.filter((key) => strongKey(key) || (key.kind === 'sku' && key.house_number === true))
}

export function searchable(keys: readonly MatchKeyDto[]) {
  return keys.some(strongKey)
}

/**
 * Trimmed text a key can carry, or nothing when it is blank or too long to search with, or a
 * number the app made up, which names no Part.
 */
export function keyText(value: string | undefined) {
  const trimmed = value?.trim().replace(/\s+/g, ' ')
  if (!trimmed || [...trimmed].length > KEY_MAX_CHARACTERS || /[\x00-\x1f\x7f]/.test(trimmed)) {
    return undefined
  }
  return isPlaceholderSku(trimmed) ? undefined : trimmed
}

/** What a key says, with its company by InvenTree's ID when it has one, or by name alone. */
function identityOf(key: MatchKeyDto, byName = false) {
  const company = (pk: string | undefined, name = '') =>
    (byName ? undefined : pk) ?? companyKey(name)

  switch (key.kind) {
    case 'mpn':
      return `mpn:${mpnKey(key.mpn)}:${company(key.manufacturer_pk, key.manufacturer)}`
    case 'type':
      return `type:${mpnKey(key.type)}:${companyKey(key.manufacturer)}`
    case 'nsn':
      return `nsn:${key.nsn}`
    case 'ipn':
      return `ipn:${mpnKey(key.ipn)}`
    case 'sku':
      return `sku:${mpnKey(key.sku)}:${company(key.supplier_pk, key.supplier)}`
    case 'batch_code':
      return `batch:${key.batch_code}`
  }
}

/**
 * Whether two key sets say the same, whether or not either knows InvenTree's ID for a company.
 * The names drafts gave are left out, as a bare name is no identifier.
 */
export function sayTheSame(
  one: readonly MatchKeyDto[],
  other: readonly MatchKeyDto[],
  names: readonly MatchKeyDto[],
) {
  const named = new Set(names.map((key) => identityOf(key, true)))

  const said = (keys: readonly MatchKeyDto[]) =>
    new Set(keys.map((key) => identityOf(key, true)).filter((key) => !named.has(key)))

  const [first, second] = [said(one), said(other)]
  return first.size === second.size && [...first].every((key) => second.has(key))
}

/**
 * Keys without repeats, within the search's bound: strong keys first in first-seen order, then
 * the weak ones, so a batch code never crowds out a key that could find the Part.
 */
export function distinctKeys(keys: readonly MatchKeyDto[], bound = MAX_MATCH_KEYS) {
  const seen = new Set<string>()
  const unique: MatchKeyDto[] = []
  // Strong keys first, so a weak key never stands in for a strong one with the same value.
  const ordered = [...keys.filter(strongKey), ...keys.filter((key) => !strongKey(key))]
  for (const key of ordered) {
    const id = identityOf(key)
    if (!seen.has(id)) {
      seen.add(id)
      unique.push(key)
    }
  }
  return [...unique.filter(strongKey), ...unique.filter((key) => !strongKey(key))].slice(0, bound)
}

/**
 * Whether keys grown from `held` find more than it did: a new key, or one that was weak and is now
 * strong, as when a searched house number turns out to be a supplier's SKU.
 */
export function addsKey(held: readonly MatchKeyDto[], grown: readonly MatchKeyDto[]) {
  return (
    grown.length > held.length || grown.filter(strongKey).length > held.filter(strongKey).length
  )
}

/** Keys from one of an Examine identity's ranked candidates. */
function candidateKeys(
  candidate: ExamineIdentityV2Dto['candidates'][number],
  maker: string | undefined,
): MatchKeyDto[] {
  const manufacturer = keyText(candidate.manufacturer) ?? maker
  const keys: MatchKeyDto[] = []
  const mpn = keyText(candidate.mpn)
  if (mpn) {
    keys.push({ kind: 'mpn', mpn, ...(manufacturer ? { manufacturer } : {}) })
  }
  // A type with its maker is a strong key of its own, searched alongside the MPN.
  const type = keyText(candidate.type)
  if (type && manufacturer) {
    keys.push({ kind: 'type', type, manufacturer })
  }
  return keys
}

/**
 * The one map from an identifier kind to the key Match searches it by, for every source: Examine's
 * match notes, Research's amendment aliases and match notes, alike. A part number, cross-reference
 * or alternate marking is an MPN with the lot's maker; a label's SKU is strong; a house or
 * distributor number is searched as a SKU but, with no supplier, can't find a Part alone; a maker
 * or packaging code isn't searched.
 */
export function aliasKey(
  kind: IdentifierKindDto,
  text: string | undefined,
  maker: string | undefined,
): MatchKeyDto[] {
  const value = keyText(text)
  if (!value) {
    return []
  }
  switch (kind) {
    case 'mpn':
    case 'cross_reference':
    case 'alternate_marking':
      return [{ kind: 'mpn', mpn: value, ...(maker ? { manufacturer: maker } : {}) }]
    case 'nsn':
      return /^[0-9]{4}-[0-9]{2}-[0-9]{3}-[0-9]{4}$/.test(value)
        ? [{ kind: 'nsn', nsn: value }]
        : []
    case 'ipn':
      return [{ kind: 'ipn', ipn: value }]
    case 'sku':
      return [{ kind: 'sku', sku: value }]
    case 'house_number':
    case 'distributor_code':
      return [{ kind: 'sku', sku: value, house_number: true }]
    case 'batch_code':
      return [{ kind: 'batch_code', batch_code: value }]
    case 'manufacturer':
    case 'packaging_code':
      return []
  }
}

/** A match note's key; a note saying a record is not this Part adds none. */
function noteKey(note: MatchNoteDto, maker: string | undefined): MatchKeyDto[] {
  if (!note.key || note.kind === 'negative') {
    return []
  }
  return aliasKey(note.key.kind, note.key.value, maker)
}

/**
 * The keys an Examine identity offers Match: each candidate's MPN (with the candidate's or the
 * lot's maker) and its type with a maker, a visible NSN, and the keys of its match notes.
 */
export function examineKeys(identity: ExamineIdentityV2Dto): MatchKeyDto[] {
  const maker = keyText(identity.maker?.name)
  const keys: MatchKeyDto[] = identity.candidates.flatMap((candidate) =>
    candidateKeys(candidate, maker),
  )
  if (identity.nsn) {
    keys.push({ kind: 'nsn', nsn: identity.nsn.value })
  }
  for (const note of identity.match_notes ?? []) {
    keys.push(...noteKey(note, maker))
  }
  return distinctKeys(keys)
}

/** Match notes' keys, by the one alias map, with the lot's maker for a part number. */
export function noteKeys(notes: readonly MatchNoteDto[] | undefined, maker: string | undefined) {
  return (notes ?? []).flatMap((note) => noteKey(note, maker))
}

/**
 * The keys a Research amendment adds: its MPN with its manufacturer (or the lot's maker), and its
 * aliases and match notes' keys by the one alias map.
 */
export function amendmentKeys(
  amendment: ResearchIdentityV1Dto,
  maker: string | undefined,
): MatchKeyDto[] {
  const manufacturer = keyText(amendment.manufacturer) ?? maker
  const keys: MatchKeyDto[] = []
  const mpn = keyText(amendment.mpn)
  if (mpn) {
    keys.push({ kind: 'mpn', mpn, ...(manufacturer ? { manufacturer } : {}) })
  }
  for (const alias of amendment.aliases ?? []) {
    keys.push(...aliasKey(alias.kind, alias.value, manufacturer))
  }
  keys.push(...noteKeys(amendment.match_notes, manufacturer))
  return keys
}

type Lot = CaptureSnapshotDto['lots'][number]

/** A lot the operator added with no evidence for Examine, whose identity is theirs. */
export function operatorLot(lot: Lot) {
  return !lot.retired && lot.origin !== 'agent' && !lot.evidence_observation_ids.length
}

/** The InvenTree Part a lot is on in Capture, in this target context; none for a draft or none. */
export function selectedPartPk(
  snapshot: CaptureSnapshotDto,
  lot: Pick<CaptureSnapshotDto['lots'][number], 'part_subject_id'> | undefined,
  targetContextId: string,
): string | undefined {
  const choice = snapshot.parts.find(({ id }) => id === lot?.part_subject_id)?.choice
  return choice?.mode === 'set' &&
    choice.value.model === 'part' &&
    choice.value.target_context_id === targetContextId
    ? choice.value.pk
    : undefined
}

function companyDraftName(snapshot: CaptureSnapshotDto, draftId: string) {
  const draft = snapshot.catalogue_drafts.find((item) => item.draft_id === draftId)
  return draft?.kind === 'manufacturer'
    ? draft.value.name
    : supplierDraft(snapshot, draftId)?.value.name
}

/** Whether a key is a confirmed identifier: an MPN with its maker or a SKU with its supplier. */
export function namesCompany(key: MatchKeyDto) {
  return (
    (key.kind === 'mpn' && (key.manufacturer_pk !== undefined || key.manufacturer !== undefined)) ||
    (key.kind === 'sku' && (key.supplier_pk !== undefined || key.supplier !== undefined))
  )
}

/**
 * What a draft gives that can be searched with: a blank or made-up number is none. The one rule for
 * a draft as it is now and for its saved versions.
 */
export function draftGives(draft: { name?: string; mpn?: string; sku?: string }) {
  return { name: keyText(draft.name), mpn: keyText(draft.mpn), sku: keyText(draft.sku) }
}

/**
 * The identifiers the operator confirmed for a lot of theirs, from its draft Part: the
 * manufacturer's MPN and the supplier's SKU, with the companies they chose. A name with no
 * manufacturer may be the MPN, but alone it isn't a strong key.
 */
export function operatorKeys(snapshot: CaptureSnapshotDto, lot: Lot): MatchKeyDto[] {
  const part = snapshot.parts.find((candidate) => candidate.id === lot.part_subject_id)
  if (!part || part.choice.mode !== 'create') {
    return []
  }
  const spec = part.choice.spec

  const companyName = (observationId: string) =>
    snapshot.observations.find((observation) => observation.id === observationId)?.label

  const keys: MatchKeyDto[] = []
  const { name, mpn, sku } = draftGives({
    name: spec.name,
    mpn: spec.manufacturer?.mpn,
    sku: spec.supplier?.sku,
  })
  if (spec.manufacturer && mpn) {
    const company = spec.manufacturer.company
    // A new manufacturer is matched by its drafted name; it has no PK yet.
    const manufacturer = keyText(
      isDraftReference(company)
        ? companyDraftName(snapshot, company.draft_id)
        : companyName(company.observation_id),
    )
    keys.push({
      kind: 'mpn',
      mpn,
      ...(manufacturer ? { manufacturer } : {}),
      ...(isDraftReference(company) ? {} : { manufacturer_pk: company.pk }),
    })
  }
  if (spec.supplier && sku) {
    const { company } = spec.supplier
    // A new supplier, like a new manufacturer, is matched by its name.
    const supplier = keyText(
      isDraftReference(company)
        ? companyDraftName(snapshot, company.draft_id)
        : companyName(company.observation_id),
    )
    keys.push({
      kind: 'sku',
      sku,
      ...(supplier ? { supplier } : {}),
      ...(isDraftReference(company) ? {} : { supplier_pk: company.pk }),
    })
  }
  if (!keys.length && name) {
    keys.push({ kind: 'mpn', mpn: name })
  }
  return distinctKeys(keys)
}
