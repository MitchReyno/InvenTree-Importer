import type { CaptureSnapshotDto } from './capture.ts'
import { effectiveSettingsIntent } from './capture-intent.ts'
import { CAPTURE_NOTE_MAX_CHARACTERS, tagKey } from './capture-primitives.ts'
import {
  LOT_STOCK_FIELDS,
  STOCK_BATCH_MAX_CHARACTERS,
  STOCK_CONDITION_LABELS,
  STOCK_CONDITION_STATUS,
  STOCK_TAGS_MAX,
  StockDetailError,
  conditionFromText,
  effectiveLotStock,
  lotStockSelections,
  normaliseStockTag,
  packagingFits,
  packagingText,
  renderStockNotes,
  stockDefaults,
  type CaptureLotStockDto,
  type CaptureLotStockEditDto,
  type LotStockSelections,
  type StockPackagingDto,
} from './capture-stock.ts'
import type { ExamineIdentityV1Dto, ResearchV1Dto } from './processing.ts'
import type { RecordFieldDto, RecordOriginDto, RecordProposedValueDto } from './records.ts'

type Lot = CaptureSnapshotDto['lots'][number]
type ProposingStep = 'examine' | 'research' | 'context'
type StockField = 'batch' | 'stock_tags' | 'packaging' | 'condition' | 'stock_notes' | 'approximate'
type Output<T> = { id: string; value: T }
type Retained = { proposal: { id: string; value: unknown }; current: boolean }
/** A Confirm's stock change before it names the values it was shown against. */
type StockChange = Omit<CaptureLotStockEditDto, 'base'>

export interface StockRecordInput {
  capture: CaptureSnapshotDto
  lot: Lot
  /** Every retained proposal by subject, with whether it still holds. */
  proposals: ReadonlyMap<string, readonly Retained[]>
  /** Examine's current quantity estimate for the lot, which makes its count approximate. */
  estimate: string | null
}

export interface StockRecordView {
  /** The lot's stock details, after its quantity, each with who set it. */
  fields: RecordFieldDto[]
  values: RecordProposedValueDto[]
  /** Every proposed (not suggested) detail as one selection, when there is one. */
  confirmAll?: CaptureLotStockEditDto
}

const OPERATOR: RecordOriginDto = { kind: 'operator' }

const clip = (text: string, limit = 256) =>
  [...text].length > limit ? `${[...text].slice(0, limit - 1).join('')}…` : text

/** The first current output of a schema about the subjects, in the order given. */
function currentOutput<T>(
  input: StockRecordInput,
  subjects: readonly string[],
  schema: string,
): Output<T> | undefined {
  for (const subject of subjects) {
    const found = (input.proposals.get(subject) ?? []).find(
      (entry) =>
        entry.current &&
        (entry.proposal.value as { schema_version?: string }).schema_version === schema,
    )
    if (found) {
      return { id: found.proposal.id, value: found.proposal.value as T }
    }
  }
  return undefined
}

/** The lot's own context tags, else the batch's; context only proposes stock tags. */
function contextTags(capture: CaptureSnapshotDto, lotId: string) {
  const own = capture.context?.find((record) => record.subject_id === lotId)?.value.tags
  if (own?.mode === 'set') {
    return [...own.value]
  }
  if (own === undefined || own.mode === 'inherit') {
    return [...effectiveSettingsIntent(capture).shared_tags.manual]
  }
  return []
}

type Selection = { mode: string; value?: unknown }

/** A stock detail merged lots disagreed on, which adds nothing until the operator chooses. */
export const UNDECIDED = 'Unknown: the merged lots disagreed. Choose a value.'

/**
 * The text the operator holds for a field once they have decided it: set on the lot, cleared or
 * unknown there (null), or inherited from a set default. Undefined while undecided.
 */
function decided<T>(
  own: Selection,
  fallback: Selection | undefined,
  text: (value: T) => string,
): string | null | undefined {
  if (own.mode === 'set') {
    return text(own.value as T)
  }
  if (own.mode === 'clear' || own.mode === 'unknown') {
    return null
  }
  if (own.mode === 'inherit' && fallback?.mode === 'set') {
    return text(fallback.value as T)
  }
  return undefined
}

const same = (value: string) => value

interface Candidate {
  field: StockField
  label: string
  value: string
  original?: string
  steps: ProposingStep[]
  proposalId?: string
  /** The selection that confirms it alone, or why it can't be confirmed as it stands. */
  confirm: StockChange | { blocked: string }
  /** The quantity its confirm also accepts: the approximate mark is the estimate's. */
  quantity?: string
  /** `held` when the operator already holds this value, so there is nothing to propose. */
  state: 'proposed' | 'suggestion' | 'held'
}

/** Proposed while the operator hasn't decided; a different decided value makes it a suggestion. */
function stateAgainst(held: string | null | undefined, proposed: string): Candidate['state'] {
  if (held === undefined) {
    return 'proposed'
  }
  return held === proposed ? 'held' : 'suggestion'
}

function hasControl(text: string) {
  return /[\x00-\x1f\x7f]/u.test(text)
}

/** Examine's packaging; a seal it couldn't read is left off. */
function examinePackaging(
  value: NonNullable<ExamineIdentityV1Dto['packaging']>,
): StockPackagingDto {
  const kind = value.kind.trim()
  return value.seal === 'unknown' ? { kind } : { kind, seal: value.seal }
}

function examineCandidates(input: StockRecordInput, examine: Output<ExamineIdentityV1Dto>) {
  const own = lotStockSelections(input.capture.stock, input.lot.id)
  const defaults = stockDefaults(input.capture.stock)
  const from = { steps: ['examine' as const], proposalId: examine.id }
  const candidates: Candidate[] = []

  const dateCode = examine.value.date_code?.trim()
  if (dateCode) {
    const blocked = hasControl(dateCode)
      ? 'This date code has a control character, so it can’t be a stock batch; set the batch on the lot.'
      : [...dateCode].length > STOCK_BATCH_MAX_CHARACTERS
        ? 'This date code is too long for a stock batch; set the batch on the lot.'
        : null
    candidates.push({
      field: 'batch',
      label: 'Stock batch',
      value: clip(dateCode),
      ...from,
      confirm: blocked ? { blocked } : { batch: { mode: 'set', value: dateCode } },
      state: stateAgainst(decided(own.batch, defaults.batch, same), dateCode),
    })
  }
  const packagingKind = examine.value.packaging?.kind.trim()
  if (examine.value.packaging && packagingKind && !hasControl(packagingKind)) {
    const packaging = examinePackaging(examine.value.packaging)
    const text = packagingText(packaging)
    candidates.push({
      field: 'packaging',
      label: 'Packaging',
      value: clip(text),
      ...from,
      confirm: packagingFits(packaging)
        ? { packaging: { mode: 'set', value: packaging } }
        : {
            blocked:
              'This is longer than InvenTree’s 50-character packaging; shorten it on the lot.',
          },
      state: stateAgainst(decided(own.packaging, defaults.packaging, packagingText), text),
    })
  }
  const written = examine.value.condition?.trim()
  if (written) {
    const condition = conditionFromText(written)
    candidates.push({
      field: 'condition',
      label: 'Condition',
      value: clip(condition ? STOCK_CONDITION_LABELS[condition] : written),
      ...(condition ? { original: clip(written) } : {}),
      ...from,
      confirm: condition
        ? { condition: { mode: 'set', value: condition } }
        : { blocked: 'This doesn’t name one of the five conditions; choose one on the lot.' },
      state: condition
        ? stateAgainst(decided(own.condition, undefined, same), condition)
        : 'proposed',
    })
  }
  return candidates
}

/** The tags Examine read: NOS when it saw signs of new old stock, and the NSN it read. */
function examineTags(examine: Output<ExamineIdentityV1Dto> | undefined) {
  return [
    ...(examine?.value.nos_signals?.length ? ['NOS'] : []),
    ...(examine?.value.nsn ? [`nsn:${examine.value.nsn}`] : []),
  ]
}

/** A tag's comparison key once stored, or none when it can't be stored as read. */
function normalisedKey(tag: string) {
  try {
    return [tagKey(normaliseStockTag(tag))]
  } catch (error) {
    if (error instanceof StockDetailError) {
      return []
    }
    throw error
  }
}

const TAGS_FULL = `A stock item's own tags hold at most ${STOCK_TAGS_MAX}; remove one to add this.`
const TAGS_NO_ROOM = `The proposed tags before this one fill the ${STOCK_TAGS_MAX} a stock item holds; confirm the ones you want first.`

/**
 * One candidate per tag the lot doesn't have yet. Each confirm adds its tag to the tags the lot
 * holds when it applies, so it can't drop one added since the record was read. Tags past the
 * room the lot's own tags leave are blocked, so Confirm all never leaves one out unseen.
 */
function tagCandidates(input: StockRecordInput, examine: Output<ExamineIdentityV1Dto> | undefined) {
  const own = lotStockSelections(input.capture.stock, input.lot.id).tags
  const ownTags = own.mode === 'set' ? own.value : []
  const effective = new Set(effectiveLotStock(input.capture.stock, input.lot.id).tags.map(tagKey))
  const sources: { tag: string; step: ProposingStep; proposalId?: string }[] = [
    ...examineTags(examine).map((tag) => ({
      tag,
      step: 'examine' as const,
      proposalId: examine?.id,
    })),
    ...contextTags(input.capture, input.lot.id).map((tag) => ({ tag, step: 'context' as const })),
  ]
  // Tags the operator set, cleared or doesn't know are decided; more are only suggested.
  const state: Candidate['state'] =
    own.mode === 'inherit' || own.mode === 'unset' ? 'proposed' : 'suggestion'
  const seen = new Set<string>()
  const candidates: Candidate[] = []
  let room = STOCK_TAGS_MAX - ownTags.length
  for (const source of sources) {
    const base = {
      field: 'stock_tags' as const,
      label: 'Tag',
      steps: [source.step],
      ...(source.proposalId ? { proposalId: source.proposalId } : {}),
    }
    let tag: string
    try {
      tag = normaliseStockTag(source.tag)
    } catch (error) {
      if (!(error instanceof StockDetailError)) {
        throw error
      }
      candidates.push({
        ...base,
        value: clip(source.tag),
        confirm: { blocked: 'This NSN isn’t 13 digits, so it can’t be a stock tag as written.' },
        state: 'proposed',
      })
      continue
    }
    const key = tagKey(tag)
    if (!tag || seen.has(key) || effective.has(key)) {
      continue
    }
    seen.add(key)
    const fits = room > 0
    room -= 1
    const full = ownTags.length >= STOCK_TAGS_MAX ? TAGS_FULL : TAGS_NO_ROOM
    candidates.push({
      ...base,
      value: clip(tag),
      confirm: fits ? { add_tags: [tag] } : { blocked: full },
      state,
    })
  }
  return candidates
}

/** The lot's notes and Research's stock notes, then Examine's markings, as one stock note. */
function notesCandidate(
  input: StockRecordInput,
  examine: Output<ExamineIdentityV1Dto> | undefined,
  research: Output<ResearchV1Dto> | undefined,
): Candidate | undefined {
  // The lot's notes, then the batch's.
  const noteText = (subject: string | null) =>
    input.capture.notes
      .filter((note) => note.subject_id === subject)
      .map((note) => note.text.trim())
      .filter(Boolean)

  const noted = [...noteText(input.lot.id), ...noteText(null)]
  const researched = (research?.value.notes ?? [])
    .filter((note) => note.record === 'stock')
    .map((note) => note.text)
  const markings = (examine?.value.markings ?? []).map((marking) => marking.text)
  const rendered = renderStockNotes({ stock: [...noted, ...researched], markings })
  if (!rendered) {
    return undefined
  }
  const sources: { step: ProposingStep; proposalId?: string }[] = [
    ...(noted.length ? [{ step: 'context' as const }] : []),
    ...(researched.length ? [{ step: 'research' as const, proposalId: research?.id }] : []),
    ...(rendered.includes('### Markings')
      ? [{ step: 'examine' as const, proposalId: examine?.id }]
      : []),
  ]
  // Notes from one step name its proposal; notes combining several name none.
  const proposalId = sources.length === 1 ? sources[0].proposalId : undefined
  const own = lotStockSelections(input.capture.stock, input.lot.id).notes
  return {
    field: 'stock_notes',
    label: 'Notes',
    value: clip(rendered),
    steps: sources.map((source) => source.step),
    ...(proposalId ? { proposalId } : {}),
    confirm:
      [...rendered].length <= CAPTURE_NOTE_MAX_CHARACTERS
        ? { notes: { mode: 'set', value: rendered } }
        : { blocked: 'These notes are too long for a stock item; edit them on the lot.' },
    state: stateAgainst(decided(own, undefined, same), rendered),
  }
}

function approximateCandidate(
  input: StockRecordInput,
  examine: Output<ExamineIdentityV1Dto> | undefined,
): Candidate | undefined {
  if (input.estimate === null || !examine) {
    return undefined
  }
  const own = lotStockSelections(input.capture.stock, input.lot.id).approximate
  return {
    field: 'approximate',
    label: 'Approximate quantity',
    value: 'Yes',
    steps: ['examine'],
    proposalId: examine.id,
    confirm: { approximate: { mode: 'set', value: true } },
    quantity: input.estimate,
    state: stateAgainst(
      decided(own, undefined, () => 'Yes'),
      'Yes',
    ),
  }
}

/**
 * The change with the lot's own selection for each field it sends, as the record shows them, so
 * the server refuses it if one has changed since.
 */
function withBase(change: StockChange, own: LotStockSelections): CaptureLotStockEditDto {
  const base: Record<string, unknown> = {}
  for (const field of LOT_STOCK_FIELDS) {
    const adds = field === 'tags' && change.add_tags !== undefined
    if (change[field] !== undefined || adds) {
      base[field] = own[field]
    }
  }
  return { ...change, base: base as CaptureLotStockDto }
}

function proposedValue(
  candidate: Candidate,
  lotId: string,
  own: LotStockSelections,
): RecordProposedValueDto {
  const blocked = 'blocked' in candidate.confirm ? candidate.confirm.blocked : undefined
  return {
    field: candidate.field,
    label: candidate.label,
    value: candidate.value,
    ...(candidate.original ? { original: candidate.original } : {}),
    step: candidate.steps[0],
    ...(candidate.steps.length > 1 ? { steps: candidate.steps } : {}),
    ...(candidate.proposalId ? { proposal_id: candidate.proposalId } : {}),
    state: candidate.state === 'suggestion' ? 'suggestion' : 'proposed',
    confirm:
      blocked === undefined
        ? {
            kind: 'lot',
            id: lotId,
            ...(candidate.quantity
              ? { quantity: { mode: 'set' as const, value: candidate.quantity } }
              : {}),
            stock: withBase(candidate.confirm as StockChange, own),
          }
        : null,
    ...(blocked === undefined ? {} : { blocked }),
  }
}

/** Every proposed detail as one selection, with the base each field was shown against. */
function confirmAllOf(candidates: readonly Candidate[], own: LotStockSelections) {
  const stock: StockChange = {}
  const tags: string[] = []
  for (const candidate of candidates) {
    if (candidate.state !== 'proposed' || 'blocked' in candidate.confirm) {
      continue
    }
    const { add_tags: added, ...rest } = candidate.confirm
    tags.push(...(added ?? []))
    Object.assign(stock, rest)
  }
  if (tags.length) {
    stock.add_tags = tags
  }
  return Object.keys(stock).length ? withBase(stock, own) : undefined
}

/**
 * The lot's effective stock details as record fields. A value is Examine's while it still
 * matches Examine's current proposal for it, as a Part field is its step's; otherwise it is the
 * operator's, including a value inherited from a batch default.
 */
function stockFields(
  input: StockRecordInput,
  candidates: readonly Candidate[],
  examine: Output<ExamineIdentityV1Dto> | undefined,
): RecordFieldDto[] {
  const effective = effectiveLotStock(input.capture.stock, input.lot.id)
  const own = lotStockSelections(input.capture.stock, input.lot.id)

  // Only the lot's own value can be Examine's; one inherited from a default is the operator's.
  const fromExamine = (matches: boolean): RecordOriginDto =>
    matches && examine ? { kind: 'step', step: 'examine', proposal_id: examine.id } : OPERATOR

  const proposed = (field: StockField) =>
    candidates.find((candidate) => candidate.field === field && candidate.steps[0] === 'examine')
      ?.value

  // By key: the value shows a label, which unmapped text Examine wrote might also read as.
  const conditionRead = candidates.find(
    (candidate) => candidate.field === 'condition' && candidate.steps[0] === 'examine',
  )?.confirm
  const examinedCondition =
    conditionRead && 'condition' in conditionRead && conditionRead.condition?.mode === 'set'
      ? conditionRead.condition.value
      : undefined

  const fields: RecordFieldDto[] = []

  const push = (name: string, value: string, origin: RecordOriginDto) =>
    fields.push({ name, value: clip(value, 512), origin })

  // An unknown value adds nothing, like none, so the record says it is still to be chosen.
  const unknown = (field: keyof typeof own, name: string) => {
    if (own[field].mode === 'unknown') {
      push(name, UNDECIDED, OPERATOR)
    }
  }

  if (effective.batch !== null) {
    const examined = own.batch.mode === 'set' && proposed('batch') === effective.batch
    push('batch', effective.batch, fromExamine(examined))
  }
  unknown('batch', 'batch')
  if (effective.tags.length) {
    const read = new Set(examineTags(examine).flatMap(normalisedKey))
    push(
      'tags',
      effective.tags.join(', '),
      fromExamine(own.tags.mode === 'set' && effective.tags.every((tag) => read.has(tagKey(tag)))),
    )
  }
  unknown('tags', 'tags')
  if (effective.packaging) {
    const text = packagingText(effective.packaging)
    push(
      'packaging',
      text,
      fromExamine(own.packaging.mode === 'set' && proposed('packaging') === text),
    )
  }
  unknown('packaging', 'packaging')
  if (effective.condition) {
    const status = STOCK_CONDITION_STATUS[effective.condition]
    const origin = fromExamine(examinedCondition === effective.condition)
    push('condition', STOCK_CONDITION_LABELS[effective.condition], origin)
    push('status', `${status.label} (${status.code})`, origin)
  }
  unknown('condition', 'condition')
  if (effective.notes) {
    push('notes', effective.notes, OPERATOR)
  }
  unknown('notes', 'notes')
  if (effective.price) {
    const { amount, currency } = effective.price
    push('unit_price', currency ? `${amount} ${currency}` : amount, OPERATOR)
  }
  unknown('price', 'unit_price')
  if (effective.approximate) {
    push('approximate', 'Yes', OPERATOR)
  }
  unknown('approximate', 'approximate')
  return fields
}

/**
 * A lot's stock details on its stock record: what it holds, with sources, and what Examine, the
 * lot's context and Research propose until the operator confirms them.
 */
export function stockRecordView(input: StockRecordInput): StockRecordView {
  const lotId = input.lot.id
  const subjects = input.lot.part_subject_id ? [lotId, input.lot.part_subject_id] : [lotId]
  const examine = currentOutput<ExamineIdentityV1Dto>(input, [lotId], 'examine-identity/1')
  const research = currentOutput<ResearchV1Dto>(input, subjects, 'research/1')

  const examined = examine ? examineCandidates(input, examine) : []

  const ofField = (field: StockField) => examined.filter((candidate) => candidate.field === field)

  const notes = notesCandidate(input, examine, research)
  const approximate = approximateCandidate(input, examine)
  const candidates = [
    ...ofField('batch'),
    ...tagCandidates(input, examine),
    ...ofField('packaging'),
    ...ofField('condition'),
    ...(approximate ? [approximate] : []),
    ...(notes ? [notes] : []),
  ]
  const shown = candidates.filter((candidate) => candidate.state !== 'held')
  const own = lotStockSelections(input.capture.stock, lotId)
  const confirmAll = confirmAllOf(shown, own)
  return {
    fields: stockFields(input, candidates, examine),
    values: shown.map((candidate) => proposedValue(candidate, lotId, own)),
    ...(confirmAll ? { confirmAll } : {}),
  }
}
