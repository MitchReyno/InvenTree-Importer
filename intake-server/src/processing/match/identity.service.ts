import type { PoolClient } from 'pg'
import { DecodeError, canonicalRecord, strictJson } from '@invimport/contracts/json'
import {
  MAX_MATCH_KEYS,
  sameCompanyName,
  validate,
  type ExamineIdentityV2Dto,
  type MatchIdentityDto,
  type MatchKeyDto,
  type MergedIdentityFieldDto,
  type ResearchIdentityV1Dto,
  type ResearchV1Dto,
} from '@invimport/contracts'
import {
  amendmentKeys,
  companiesAgree,
  companyWords,
  distinctKeys,
  examineKeys,
  keyText,
  mpnKey,
  namesCompany,
  noteKeys,
  sayTheSame,
  strongKey,
} from './keys.ts'
import { proposalValueBytes } from '#/processing/reads.service.ts'

/** A lot's identity takes in at most this many noted proposals, as its contract bounds. */
const MAX_NOTED = 32
/**
 * Amendments a lot's identity takes in: successors pin Examine's identity and every amendment,
 * and an input pins at most 16 proposals.
 */
export const MAX_AMENDMENTS = 15
/** Most merged fields a Match read carries, as its contract bounds them. */
const MAX_MERGED_FIELDS = 64
/** Aliases a label names after the part number. */
const LABEL_ALIASES = 2
/** A Capture label's bound. */
const LABEL_MAX_CHARACTERS = 256

/** The proposals a lot's identity rests on, decoded from their retained bytes. */
export interface IdentityProposals {
  base?: ExamineIdentityV2Dto
  amendments: { id: string; value: ResearchIdentityV1Dto }[]
  notes: { id: string; value: ResearchV1Dto }[]
}

async function proposalValue(client: PoolClient, id: string): Promise<unknown> {
  const rows = await proposalValueBytes(client, id)
  if (!rows.rows[0]) {
    throw new DecodeError('match_identity_proposal_missing')
  }
  return strictJson(rows.rows[0].value_bytes.toString('utf8'))
}

/** Reads Examine's base identity, the applied amendments and the notes an identity names. */
export async function identityProposals(
  client: PoolClient,
  identity: MatchIdentityDto,
): Promise<IdentityProposals> {
  let base: ExamineIdentityV2Dto | undefined
  if (identity.kind === 'examine') {
    const value = await proposalValue(client, identity.proposal_id)
    validate('ExamineIdentityV2', value)
    base = value as ExamineIdentityV2Dto
  }
  const amendments: IdentityProposals['amendments'] = []
  for (const id of identity.amendments ?? []) {
    const value = await proposalValue(client, id)
    validate('ResearchIdentityV1', value)
    amendments.push({ id, value: value as ResearchIdentityV1Dto })
  }
  const notes: IdentityProposals['notes'] = []
  for (const id of identity.notes ?? []) {
    const value = await proposalValue(client, id)
    validate('ResearchV1', value)
    notes.push({ id, value: value as ResearchV1Dto })
  }
  return { ...(base ? { base } : {}), amendments, notes }
}

/** The maker the lot's identity names last: an amendment's manufacturer, else Examine's maker. */
function makerOf(proposals: IdentityProposals) {
  for (const amendment of [...proposals.amendments].reverse()) {
    const named = keyText(amendment.value.manufacturer)
    if (named) {
      return named
    }
  }
  // Examine's maker, else the one its first candidate with a maker names.
  const candidate = proposals.base?.candidates.find((item) => keyText(item.manufacturer))
  return keyText(proposals.base?.maker?.name) ?? keyText(candidate?.manufacturer)
}

/** The part number the identity names last: an amendment's, else Examine's first candidate's. */
function mergedMpn(proposals: IdentityProposals) {
  for (const amendment of [...proposals.amendments].reverse()) {
    const named = keyText(amendment.value.mpn)
    if (named) {
      return named
    }
  }
  for (const candidate of proposals.base?.candidates ?? []) {
    const named = keyText(candidate.mpn)
    if (named) {
      return named
    }
  }
  return undefined
}

/**
 * The keys a lot's identity offers Match: its base's (Examine's identity, or the operator's
 * confirmed identifiers given), each applied amendment's and each match note's.
 */
export function identityKeys(
  proposals: IdentityProposals,
  operatorKeys: readonly MatchKeyDto[],
  bound?: number,
) {
  const maker = makerOf(proposals)
  const keys: MatchKeyDto[] = proposals.base ? examineKeys(proposals.base) : [...operatorKeys]
  for (const amendment of proposals.amendments) {
    keys.push(...amendmentKeys(amendment.value, maker))
  }
  for (const note of proposals.notes) {
    keys.push(...noteKeys(note.value.match_notes, maker))
  }
  // The merged part number with the merged maker, as when Examine read the MPN and Research only
  // added who makes it. Paired only when an amendment supplied one of them, so two of Examine's
  // candidates are never combined into a key neither had.
  const mpn = mergedMpn(proposals)
  const amended = proposals.amendments.some(
    (amendment) => keyText(amendment.value.mpn) || keyText(amendment.value.manufacturer),
  )
  if (mpn && maker && amended) {
    keys.push({ kind: 'mpn', mpn, manufacturer: maker })
  }
  return distinctKeys(keys, bound)
}

/**
 * An identity's search keys, and the keys its core gives with its match notes left out, which an
 * outcome is pinned to: one builder for every search request.
 */
export async function searchKeysOf(
  client: PoolClient,
  identity: MatchIdentityDto,
  operatorKeys: readonly MatchKeyDto[] = [],
) {
  const proposals = await identityProposals(client, identity)
  return {
    keys: identityKeys(proposals, operatorKeys),
    coreKeys: identityKeys({ ...proposals, notes: [] }, operatorKeys),
  }
}

/**
 * Whether Research's amendments still describe the lot when the operator gives `keys` after `held`:
 * it says the same, so only who gives an identifier changed, and Research named their part last.
 */
export function amendmentsStand(
  proposals: IdentityProposals,
  held: readonly MatchKeyDto[],
  keys: readonly MatchKeyDto[],
) {
  const names = [...held, ...keys].filter((key) => !namesCompany(key))
  const [before, after] = [identityKeys(proposals, held), identityKeys(proposals, keys)]
  const given = keys.filter(namesCompany)
  return (
    allowsMpn(given, mergedMpn(proposals)) &&
    allowsMaker(given, makerOf(proposals)) &&
    sayTheSame(before, after, names)
  )
}

function examineFields(base: ExamineIdentityV2Dto, proposalId: string): MergedIdentityFieldDto[] {
  const fields: MergedIdentityFieldDto[] = []
  const source = { stage: 'examine' as const, proposal_id: proposalId }
  const maker = keyText(base.maker?.name)
  if (maker) {
    fields.push({ field: 'manufacturer', value: maker, ...source })
  }
  for (const candidate of base.candidates) {
    const mpn = keyText(candidate.mpn)
    if (mpn) {
      fields.push({ field: 'mpn', value: mpn, ...source })
    }
    // A candidate's own maker counts as the identity's too, as Match searches with it.
    const named = keyText(candidate.manufacturer)
    const known = fields.some((field) => field.field === 'manufacturer' && field.value === named)
    if (named && !known) {
      fields.push({ field: 'manufacturer', value: named, ...source })
    }
  }
  for (const note of base.match_notes ?? []) {
    const value = keyText(note.key?.value)
    if (note.kind === 'alias' && note.key && value) {
      fields.push({ field: 'alias', value, kind: note.key.kind, ...source })
    }
  }
  return fields
}

export function operatorFields(operatorKeys: readonly MatchKeyDto[]): MergedIdentityFieldDto[] {
  return operatorKeys.flatMap((key): MergedIdentityFieldDto[] => {
    if (key.kind !== 'mpn') {
      return []
    }
    const maker = key.manufacturer
    return [
      { field: 'mpn', value: key.mpn, stage: 'operator' },
      ...(maker
        ? [{ field: 'manufacturer' as const, value: maker, stage: 'operator' as const }]
        : []),
    ]
  })
}

/**
 * A lot's merged identity: Examine's base (or the operator's identifiers), then each applied
 * amendment in order. An amendment's MPN or manufacturer takes that field over, keeping its own
 * source, but never puts another value over one `held` has: another MPN is then an alias, and
 * theirs stay the lot's (`withHeld`).
 * Aliases accumulate. Each field names the stage and proposal it came from.
 */
export function mergeIdentity(
  proposals: IdentityProposals,
  baseProposalId: string | undefined,
  operatorKeys: readonly MatchKeyDto[] = [],
  held: readonly MatchKeyDto[] = [],
): MergedIdentityFieldDto[] {
  return mergedFields(proposals, baseProposalId, operatorKeys, held).slice(0, MAX_MERGED_FIELDS)
}

/** Whether the operator holds no MPN, or this one. */
const allowsMpn = (held: readonly MatchKeyDto[], mpn: string | undefined) =>
  !mpn || held.every((key) => key.kind !== 'mpn' || mpnKey(key.mpn) === mpnKey(mpn))

/** Whether the operator names no manufacturer, or this company. */
const allowsMaker = (held: readonly MatchKeyDto[], maker: string | undefined) =>
  !maker ||
  held.every(
    (key) => key.kind !== 'mpn' || !key.manufacturer || sameCompanyName(key.manufacturer, maker),
  )

/**
 * The merged fields with the operator's MPN and manufacturer as the lot's, which are the first of
 * each: whoever gives that one, or else the operator's own in place of every other.
 */
function withHeld(fields: MergedIdentityFieldDto[], held: readonly MatchKeyDto[]) {
  const own = operatorFields(held)

  const theirs = (name: 'mpn' | 'manufacturer') => {
    const all = fields.filter(({ field }) => field === name)
    const given = own.filter(({ field }) => field === name)
    const allows = name === 'mpn' ? allowsMpn : allowsMaker
    const same = all.filter(({ value }) => allows(held, value))
    return given.length && !same.length
      ? given
      : [...same, ...all.filter((field) => !same.includes(field))]
  }

  return [
    ...theirs('mpn'),
    ...theirs('manufacturer'),
    ...fields.filter(({ field }) => !['mpn', 'manufacturer'].includes(field)),
  ]
}

/** Every merged field, however many. */
function mergedFields(
  proposals: IdentityProposals,
  baseProposalId: string | undefined,
  operatorKeys: readonly MatchKeyDto[],
  held: readonly MatchKeyDto[] = [],
) {
  let fields =
    proposals.base && baseProposalId
      ? examineFields(proposals.base, baseProposalId)
      : operatorFields(operatorKeys)
  for (const amendment of proposals.amendments) {
    const value = amendment.value
    const source = { stage: 'research' as const, proposal_id: amendment.id }
    const mpn = keyText(value.mpn)
    const another = !allowsMpn(held, mpn)
    if (mpn && another && !fields.some(({ value: known }) => mpnKey(known) === mpnKey(mpn))) {
      fields.push({ field: 'alias', value: mpn, kind: 'mpn', ...source })
    }
    if (mpn && !another) {
      fields = [
        { field: 'mpn', value: mpn, ...source },
        ...fields.filter((field) => field.field !== 'mpn'),
      ]
    }
    const manufacturer = keyText(value.manufacturer)
    if (manufacturer && allowsMaker(held, manufacturer)) {
      fields = [
        ...fields.filter((field) => field.field !== 'manufacturer'),
        { field: 'manufacturer', value: manufacturer, ...source },
      ]
    }
    for (const alias of value.aliases ?? []) {
      const text = keyText(alias.value)
      const known = fields.some((field) => field.field === 'alias' && field.value === text)
      if (text && !known) {
        fields.push({ field: 'alias', value: text, kind: alias.kind, ...source })
      }
    }
  }
  return withHeld(fields, held)
}

/**
 * What a lot's identity says, whoever said it: its merged values with aliases' kinds, an operator's
 * SKU counted as an alias, and the fields Examine could not determine that no amendment gave since.
 * Equal for two identities that say the same.
 */
export function identityContent(
  identity: MatchIdentityDto,
  proposals: IdentityProposals,
  coreKeys: readonly MatchKeyDto[],
) {
  const { base } = proposals
  const baseId = identity.kind === 'examine' ? identity.proposal_id : undefined
  const merged = mergedFields(proposals, baseId, coreKeys).map(({ field, value, ...rest }) =>
    canonicalRecord({ field, value, ...('kind' in rest && rest.kind ? { kind: rest.kind } : {}) }),
  )
  // A house number comes from an amendment's alias, which `merged` has with its own kind.
  const skus = (base ? [] : coreKeys).flatMap((key) =>
    key.kind === 'sku' && !key.house_number
      ? [canonicalRecord({ field: 'alias', value: key.sku, kind: 'sku' })]
      : [],
  )
  const undetermined = (['mpn', 'manufacturer'] as const).filter(
    (field) =>
      base?.undetermined?.[field] &&
      !proposals.amendments.some((amendment) => keyText(amendment.value[field])),
  )
  return canonicalRecord({ fields: [...new Set([...merged, ...skus])].sort(), undetermined })
}

/** The fields in which two identities' contents differ; all of them when one isn't known. */
export function changedIdentityFields(before: string | undefined, after: string | undefined) {
  const parts = (content: string | undefined, field: string) => {
    if (content === undefined) {
      return undefined
    }
    const { fields, undetermined } = JSON.parse(content) as {
      fields: string[]
      undetermined: string[]
    }
    const values = fields.filter((text) => (JSON.parse(text) as { field: string }).field === field)
    return JSON.stringify([values, undetermined.includes(field)])
  }

  const differs = (field: string) => {
    const [left, right] = [parts(before, field), parts(after, field)]
    return left === undefined || right === undefined || left !== right
  }

  return [
    ...(['mpn', 'manufacturer'] as const).filter(differs),
    ...(differs('alias') ? (['aliases'] as const) : []),
  ]
}

/** How an amendment stands against the lot's identity before it. */
export type AmendmentKind = 'unresolved' | 'replacing' | 'refinement'

/** Whether one part number refines the other: equal, or one a more specific form of the other. */
function refines(left: string, right: string) {
  const a = mpnKey(left)
  const b = mpnKey(right)
  return a.startsWith(b) || b.startsWith(a)
}

/**
 * Whether an amendment is unresolved, names a different part, or refines the identity. It names
 * a different part when its MPN refines none the identity already has, or its manufacturer
 * disagrees with the one the identity names; an operator's value is never replaced either.
 */
export function amendmentKind(
  before: readonly MergedIdentityFieldDto[],
  amendment: ResearchIdentityV1Dto,
): AmendmentKind {
  // Checked before the resolution: even an unresolved amendment never puts another part, or a
  // value over the operator's, into the identity.
  if (overridesOperator(before, amendment)) {
    return 'replacing'
  }
  const mpn = keyText(amendment.mpn)
  const known = before.filter((field) => field.field === 'mpn').map((field) => field.value)
  if (mpn && known.length && !known.some((value) => refines(mpn, value))) {
    return 'replacing'
  }
  // A maker that agrees with none the identity names, its candidates' included, is another part.
  const manufacturer = keyText(amendment.manufacturer)
  const makers = before
    .filter((field) => field.field === 'manufacturer')
    .map((field) => field.value)
  if (
    manufacturer &&
    makers.length &&
    !makers.some((maker) => companiesAgree(manufacturer, maker))
  ) {
    return 'replacing'
  }
  return amendment.resolution === 'unresolved' ? 'unresolved' : 'refinement'
}

/**
 * Whether an amendment would change a value the operator confirmed: a part number other than
 * theirs (even a more specific one), or another maker. Those are asked about, never merged.
 */
function overridesOperator(
  before: readonly MergedIdentityFieldDto[],
  amendment: ResearchIdentityV1Dto,
) {
  const confirmed = (field: MergedIdentityFieldDto['field']) =>
    before
      .filter((item) => item.stage === 'operator' && item.field === field)
      .map((item) => item.value)

  const mpn = keyText(amendment.mpn)
  const mpns = confirmed('mpn')
  if (mpn && mpns.length && !mpns.some((value) => mpnKey(value) === mpnKey(mpn))) {
    return true
  }
  const manufacturer = keyText(amendment.manufacturer)
  // A shorter form of the operator's name isn't worth a question, and the merge keeps theirs.
  const makers = confirmed('manufacturer')
  return Boolean(
    manufacturer && makers.length && !makers.some((maker) => companiesAgree(manufacturer, maker)),
  )
}

/** The fields an amendment adds or changes, as a revision names them. */
export function amendedFields(amendment: ResearchIdentityV1Dto) {
  const fields: (
    'mpn' | 'manufacturer' | 'aliases' | 'cross_references' | 'resolution' | 'match_notes'
  )[] = []
  if (amendment.mpn !== undefined) {
    fields.push('mpn')
  }
  if (amendment.manufacturer !== undefined) {
    fields.push('manufacturer')
  }
  if (amendment.aliases?.length) {
    fields.push('aliases')
  }
  if (amendment.cross_references?.length) {
    fields.push('cross_references')
  }
  if (amendment.resolution === 'unresolved') {
    fields.push('resolution')
  }
  if (amendment.match_notes?.length) {
    fields.push('match_notes')
  }
  return fields
}

/**
 * The label an identified lot is proposed under: its part number, its maker's name in lower case
 * without legal suffixes, and up to two of its house or distributor numbers, such as
 * "1N4148W-7-F diodes (TK-1N4148)". None until the identity has a part number.
 */
export function identifiedLabel(fields: readonly MergedIdentityFieldDto[]) {
  const mpn = fields.find((field) => field.field === 'mpn')?.value
  if (!mpn) {
    return undefined
  }
  const maker = fields.find((field) => field.field === 'manufacturer')?.value
  const aliases = fields
    .filter((field) => field.field === 'alias' && mpnKey(field.value) !== mpnKey(mpn))
    .slice(0, LABEL_ALIASES)
    .map((field) => field.value)
  const words = [mpn, ...(maker ? [companyWords(maker).join(' ')] : [])].filter(Boolean)
  const label = aliases.length ? `${words.join(' ')} (${aliases.join(', ')})` : words.join(' ')
  return [...label].slice(0, LABEL_MAX_CHARACTERS).join('')
}

/**
 * Why an identity can't take in one more proposal, as the publishing session is told: its
 * proposals or its strong keys would pass their bound. `carried` is every key it would then give.
 */
export function identityFull(
  identity: MatchIdentityDto,
  kind: 'amendment' | 'note',
  carried: readonly MatchKeyDto[],
) {
  if (kind === 'amendment' && (identity.amendments?.length ?? 0) >= MAX_AMENDMENTS) {
    return "This lot's identity already holds as many amendments as it can; publish research/1 instead."
  }
  if (kind === 'note' && (identity.notes?.length ?? 0) >= MAX_NOTED) {
    return "This lot's identity already holds as many match notes as it can. Publish again without the match notes that add an identifier."
  }
  const strong = carried.filter(strongKey).length
  return strong > MAX_MATCH_KEYS
    ? `The lot's identity would carry ${strong} search keys, more than Match searches with (${MAX_MATCH_KEYS}). Publish fewer new aliases or notes.`
    : undefined
}

/** An identity with one more applied amendment. */
export function withAmendment(identity: MatchIdentityDto, proposalId: string): MatchIdentityDto {
  return { ...identity, amendments: [...(identity.amendments ?? []), proposalId] }
}

/** An identity with one more proposal whose match notes add keys. */
export function withNote(identity: MatchIdentityDto, proposalId: string): MatchIdentityDto {
  return { ...identity, notes: [...(identity.notes ?? []), proposalId] }
}

/**
 * The proposals that say what a lot is, which a stage starts from: Examine's identity and the
 * amendments merged into it; an operator's identity has only its amendments.
 */
export function pinsOf(identity: MatchIdentityDto) {
  const base = identity.kind === 'examine' ? [identity.proposal_id] : []
  return [...base, ...(identity.amendments ?? [])]
}
