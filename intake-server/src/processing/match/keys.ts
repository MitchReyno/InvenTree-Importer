import { MAX_MATCH_KEYS, isDraftReference } from '@invimport/contracts'
import type {
  CaptureSnapshotDto,
  ExamineIdentityV1Dto,
  MatchKeyDto,
  IdentifierKindDto,
  MatchNoteDto,
  ResearchIdentityV1Dto,
} from '@invimport/contracts'

/** A lot's identity carries at most this many keys into a search. */
/** The longest identity text Examine or a draft can give, so no key is dropped as too long. */
const KEY_MAX_CHARACTERS = 256

/**
 * How Match compares part numbers: case and whitespace are ignored, punctuation is kept, since
 * `1N4148W-7-F` and `1N4148W7F` can be different orderable parts.
 */
export function mpnKey(value: string) {
  return value.normalize('NFKC').toUpperCase().replace(/\s+/g, '')
}

const COMPANY_SUFFIXES = new Set([
  'inc',
  'incorporated',
  'corp',
  'corporation',
  'co',
  'company',
  'ltd',
  'limited',
  'llc',
  'gmbh',
  'ag',
  'sa',
  'plc',
  'nv',
  'bv',
  'semiconductor',
  'semiconductors',
  'electronics',
  'technology',
  'technologies',
  'international',
  'group',
])

/** A company name's case-folded words, without trailing legal or trade suffixes. */
export function companyWords(name: string) {
  const words = name
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
  while (words.length > 1 && COMPANY_SUFFIXES.has(words[words.length - 1])) {
    words.pop()
  }
  return words
}

/** A company name as Match compares it: case-folded words without legal or trade suffixes. */
export function companyKey(name: string) {
  return companyWords(name).join('')
}

/** Two company names agree when their keys are equal or one starts the other (three or more). */
export function companiesAgree(left: string, right: string) {
  const a = companyKey(left)
  const b = companyKey(right)
  if (!a || !b) {
    return false
  }
  if (a === b) {
    return true
  }
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a]
  return shorter.length >= 3 && longer.startsWith(shorter)
}

/** Whether a key alone can find the lot's Part: an MPN or type with its maker, NSN, IPN or SKU. */
export function strongKey(key: MatchKeyDto) {
  switch (key.kind) {
    case 'mpn':
      return key.manufacturer !== undefined || key.manufacturer_pk !== undefined
    case 'sku':
      // A house or distributor number with no supplier can't find a Part alone.
      return key.house_number !== true
    case 'type':
    case 'nsn':
    case 'ipn':
      return true
    case 'batch_code':
      return false
  }
}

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

/** Trimmed text a key can carry, or nothing when it is blank or too long to search with. */
export function keyText(value: string | undefined) {
  const trimmed = value?.trim().replace(/\s+/g, ' ')
  if (!trimmed || [...trimmed].length > KEY_MAX_CHARACTERS || /[\x00-\x1f\x7f]/.test(trimmed)) {
    return undefined
  }
  return trimmed
}

function identityOf(key: MatchKeyDto) {
  switch (key.kind) {
    case 'mpn':
      return `mpn:${mpnKey(key.mpn)}:${key.manufacturer_pk ?? companyKey(key.manufacturer ?? '')}`
    case 'type':
      return `type:${mpnKey(key.type)}:${companyKey(key.manufacturer)}`
    case 'nsn':
      return `nsn:${key.nsn}`
    case 'ipn':
      return `ipn:${mpnKey(key.ipn)}`
    case 'sku':
      return `sku:${mpnKey(key.sku)}:${key.supplier_pk ?? companyKey(key.supplier ?? '')}`
    case 'batch_code':
      return `batch:${key.batch_code}`
  }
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

/** Keys from one of an Examine identity's ranked candidates. */
function candidateKeys(
  candidate: ExamineIdentityV1Dto['candidates'][number],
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
export function examineKeys(identity: ExamineIdentityV1Dto): MatchKeyDto[] {
  const maker = keyText(identity.maker?.name)
  const keys: MatchKeyDto[] = identity.candidates.flatMap((candidate) =>
    candidateKeys(candidate, maker),
  )
  if (identity.nsn) {
    keys.push({ kind: 'nsn', nsn: identity.nsn })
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
  return (
    lot.retired !== true && lot.origin !== 'agent' && !(lot.evidence_observation_ids ?? []).length
  )
}

/**
 * The identifiers the operator confirmed for a lot of theirs, from its draft Part: the
 * manufacturer's MPN and the supplier's SKU, with the companies they chose. A name with no
 * manufacturer may be the MPN, but alone it isn't a strong key.
 */
function draftManufacturerName(snapshot: CaptureSnapshotDto, draftId: string) {
  const draft = snapshot.catalogue_drafts?.find((item) => item.draft_id === draftId)
  return draft?.kind === 'manufacturer' ? draft.value.name : undefined
}

export function operatorKeys(snapshot: CaptureSnapshotDto, lot: Lot): MatchKeyDto[] {
  const part = snapshot.parts.find((candidate) => candidate.id === lot.part_subject_id)
  if (!part || part.choice.mode !== 'create') {
    return []
  }
  const spec = part.choice.spec

  const companyName = (observationId: string) =>
    snapshot.observations.find((observation) => observation.id === observationId)?.label

  const keys: MatchKeyDto[] = []
  const mpn = keyText(spec.manufacturer?.mpn)
  if (spec.manufacturer && mpn) {
    const company = spec.manufacturer.company
    // A new manufacturer is matched by its drafted name; it has no PK yet.
    const manufacturer = keyText(
      isDraftReference(company)
        ? draftManufacturerName(snapshot, company.draft_id)
        : companyName(company.observation_id),
    )
    keys.push({
      kind: 'mpn',
      mpn,
      ...(manufacturer ? { manufacturer } : {}),
      ...(isDraftReference(company) ? {} : { manufacturer_pk: company.pk }),
    })
  }
  const sku = keyText(spec.supplier?.sku)
  if (spec.supplier && sku) {
    const supplier = keyText(companyName(spec.supplier.company.observation_id))
    keys.push({
      kind: 'sku',
      sku,
      ...(supplier ? { supplier } : {}),
      supplier_pk: spec.supplier.company.pk,
    })
  }
  const name = keyText(spec.name)
  if (!keys.length && name) {
    keys.push({ kind: 'mpn', mpn: name })
  }
  return distinctKeys(keys)
}
