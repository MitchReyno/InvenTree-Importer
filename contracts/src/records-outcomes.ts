import type { AskingField } from './asking-fields.ts'
import type {
  BatchRecordDto,
  RecordFieldDto,
  RecordOriginDto,
  RecordProposedValueDto,
} from './records.ts'
import {
  STOCK_CONDITION_STATUS,
  type StockConditionDto,
  type StockPackagingDto,
} from './capture-stock.ts'
import { stockFactConfirm } from './records-stock.ts'
import type { FieldOutcome, ValueOutcome } from './value-outcome.ts'

/** The lot record's field for each stock fact a `/7` lot asks about. */
const STOCK_RECORD_FIELDS = { date_code: 'batch', packaging: 'packaging', condition: 'condition' }

const FIELD_WORDS: Record<AskingField, string> = {
  mpn: 'MPN',
  manufacturer: 'manufacturer',
  quantity: 'quantity',
  packaging: 'packaging',
  date_code: 'date code',
  condition: 'condition',
}

const MODEL_KEYS: Record<string, string> = {
  quantity: 'quantity',
  packaging: 'packaging',
  batch: 'date_code',
  condition: 'condition',
  mpn: 'mpn',
  name: 'name',
  description: 'description',
  category: 'category',
}

/** An agent value's outcome, and whether approval waits until the operator confirms or replaces it. */
type AgentOutcome = ValueOutcome & { blocks?: true }

/** Every reader of what stops approval asks this, so a value's words and Review's issue agree. */
const needsConfirming = ({ field, outcome }: FieldOutcome) =>
  outcome.used === 'provisional' && field.asks

const withBlocks = (item: FieldOutcome): AgentOutcome =>
  needsConfirming(item) ? { ...item.outcome, blocks: true } : item.outcome

/**
 * The agent's outcome for the field a proposed value or Review candidate stands for: none for the
 * operator's own context, a field the model doesn't place (tags, notes), or one the operator gave.
 */
export function outcomeFor(
  outcomes: readonly FieldOutcome[],
  value: { field: string; template_pk?: string; step?: string },
): AgentOutcome | undefined {
  if (value.step === 'context') {
    return undefined
  }
  if (value.field === 'parameter') {
    const found = outcomes.find(
      (item) =>
        item.outcome.from === 'agent' &&
        item.field.field === 'parameter' &&
        item.field.template_pk === value.template_pk,
    )
    return found && withBlocks(found)
  }
  const key = MODEL_KEYS[value.field]
  if (key === 'mpn') {
    const use = pairUse(outcomes, 'mpn')
    return use && { ...use.outcome, used: use.used }
  }
  return key === undefined ? undefined : agentOutcome(outcomes, key)
}

type PairField = 'mpn' | 'manufacturer'

const lacksItsPair = ({ field, outcome }: FieldOutcome) =>
  outcome.used === 'shown' && field.shownOnly === 'identity_incomplete'

/** How far a used value can be used, from least: the pair is used no further than its lesser. */
const LESSER = ['held', 'provisional', 'accepted'] as const

/**
 * How an MPN or manufacturer is used beside the other: they are one edit, so one that would be
 * used further than the other waits on it instead. One given alone is used by its own outcome.
 */
function pairUse(outcomes: readonly FieldOutcome[], field: PairField) {
  const other: PairField = field === 'mpn' ? 'manufacturer' : 'mpn'
  const outcome = agentOutcome(outcomes, field)
  const beside = agentOutcome(outcomes, other)
  if (!outcome) {
    return undefined
  }
  const [own, limit] = [outcome.used, beside?.used].map((used) =>
    LESSER.findIndex((item) => item === used),
  )
  // Confirming one confirms both, so approval waits for either.
  const blocks = outcome.blocks ?? beside?.blocks
  const shown = { ...outcome, ...(blocks ? { blocks } : {}) }
  // Read without the other, which the identity needs before it can be imported at all.
  if (outcomes.some((item) => item.field.key === field && lacksItsPair(item))) {
    return { outcome: shown, used: outcome.used, waits_on: other }
  }
  return own >= 0 && limit >= 0 && limit < own
    ? { outcome: shown, used: LESSER[limit], waits_on: other }
    : { outcome: shown, used: outcome.used }
}

/** A pair member's use as its record or proposed value carries it. */
function pairFields(outcomes: readonly FieldOutcome[], field: PairField) {
  const use = pairUse(outcomes, field)
  if (!use) {
    return undefined
  }
  return use.waits_on
    ? { ...blocksOf(use.outcome), used: use.used, waits_on: use.waits_on }
    : fieldsOf(use.outcome)
}

/**
 * Whether Confirm all leaves a value out (design D9). It writes only what still waits for the
 * operator: never a value held for an answer, nor one already filling its field, which it would
 * make the operator's. Every Confirm all asks this.
 */
export function leftOutOfConfirmAll(
  outcomes: readonly FieldOutcome[],
  value: { field: string; template_pk?: string; step?: string },
  fills: boolean,
) {
  return fills || outcomeFor(outcomes, value)?.used === 'held'
}

/** The agent's outcome for a field; none when the operator gave it, so the agent's value isn't used. */
function agentOutcome(outcomes: readonly FieldOutcome[], key: string) {
  const found = outcomes.find((item) => item.field.key === key && item.outcome.from === 'agent')
  return found && withBlocks(found)
}

const blocksOf = ({ blocks }: AgentOutcome) => (blocks ? { blocks } : {})

function fieldsOf(outcome: AgentOutcome) {
  return {
    used: outcome.used,
    ...blocksOf(outcome),
    ...(outcome.reasons.length ? { reasons: outcome.reasons } : {}),
  }
}

/** An origin for a value the agent's outcome lets fill its field, or the origin as it was. */
export function agentOrigin(origin: RecordOriginDto, outcome: AgentOutcome | undefined) {
  if (!outcome || (outcome.used !== 'accepted' && outcome.used !== 'provisional')) {
    return origin
  }
  if (origin.kind !== 'step' && origin.kind !== 'estimate') {
    return origin
  }
  return { ...origin, ...fieldsOf(outcome) } as RecordOriginDto
}

/** An MPN's or manufacturer's origin where the pair fills a created Part. */
export function pairOrigin(
  origin: RecordOriginDto,
  outcomes: readonly FieldOutcome[],
  field: PairField,
) {
  const use = pairFields(outcomes, field)
  return use && origin.kind === 'step' && (use.used === 'accepted' || use.used === 'provisional')
    ? ({ ...origin, ...use } as RecordOriginDto)
    : origin
}

/** The output that gave an accepted agent value, which a plan using the value keeps as its source. */
export interface AgentValueSource {
  /** The value's key in the field model. */
  field: string
  step: 'examine' | 'research'
  proposal_id: string
}

export const sourceOf = ({ field }: FieldOutcome): AgentValueSource => ({
  field: field.key,
  step: field.step,
  proposal_id: field.proposal_id,
})

const STOCK_KEYS: ReadonlySet<string> = new Set(['quantity', ...Object.keys(STOCK_RECORD_FIELDS)])

/** The sources of the accepted agent values a lot's stock item takes. */
export const stockSources = (outcomes: readonly FieldOutcome[]) =>
  outcomes
    .filter(
      ({ field, outcome }) =>
        outcome.from === 'agent' && outcome.used === 'accepted' && STOCK_KEYS.has(field.key),
    )
    .map(sourceOf)

/** Accepted agent stock facts, as the stock details they fill. */
export interface AgentStock {
  batch?: string
  packaging?: StockPackagingDto
  condition?: StockConditionDto
}

/**
 * The stock details a lot's accepted agent facts fill, set exactly as confirming each would set it.
 * A fact Confirm can't take as it stands is provisional, so it never gets here.
 */
export function agentStock(outcomes: readonly FieldOutcome[]): AgentStock | undefined {
  const stock: AgentStock = {}
  for (const { field, outcome } of outcomes) {
    const accepted = outcome.from === 'agent' && outcome.used === 'accepted'
    if (!accepted || !isStockFact(field.key)) {
      continue
    }
    const set = stockFactConfirm(field.key, field.value)?.confirm
    if (!set || 'blocked' in set) {
      continue
    }
    Object.assign(
      stock,
      set.batch?.mode === 'set' ? { batch: set.batch.value } : {},
      set.packaging?.mode === 'set' ? { packaging: set.packaging.value } : {},
      set.condition?.mode === 'set' ? { condition: set.condition.value } : {},
    )
  }
  return Object.keys(stock).length ? stock : undefined
}

function isStockFact(key: string): key is keyof typeof STOCK_RECORD_FIELDS {
  return Object.hasOwn(STOCK_RECORD_FIELDS, key)
}

/** The lot's estimated quantity as its outcome uses it: null while held. */
export function estimateUse(outcomes: readonly FieldOutcome[]) {
  return agentOutcome(outcomes, 'quantity')
}

/**
 * The lot's stock facts that its accepted or provisional agent values fill, where the lot holds
 * none of its own: shown with the proposal's level and sources.
 */
export function agentStockFields(
  outcomes: readonly FieldOutcome[],
  fields: readonly RecordFieldDto[],
  values: readonly RecordProposedValueDto[],
): RecordFieldDto[] {
  const filled: RecordFieldDto[] = []
  for (const [fact, name] of Object.entries(STOCK_RECORD_FIELDS)) {
    const outcome = agentOutcome(outcomes, fact)
    const value = values.find(
      (item) => item.field === name && item.state === 'proposed' && item.step === 'examine',
    )
    if (!outcome || !value?.proposal_id || fields.some((field) => field.name === name)) {
      continue
    }
    if (outcome.used !== 'accepted' && outcome.used !== 'provisional') {
      continue
    }
    const origin = agentOrigin(
      {
        kind: 'step',
        step: 'examine',
        proposal_id: value.proposal_id,
        ...(value.confidence ? { confidence: value.confidence } : {}),
        ...(value.source_kind ? { source_kind: value.source_kind } : {}),
        ...(value.sources ? { sources: value.sources } : {}),
        ...(value.stated_reason ? { stated_reason: value.stated_reason } : {}),
      },
      outcome,
    )
    filled.push({ name, value: value.value, origin })
    const condition = conditionOf(value)
    if (condition) {
      const status = STOCK_CONDITION_STATUS[condition]
      filled.push({ name: 'status', value: `${status.label} (${status.code})`, origin })
    }
  }
  return filled
}

function conditionOf(value: RecordProposedValueDto): StockConditionDto | undefined {
  const confirm = value.confirm
  if (value.field !== 'condition' || !confirm || !('stock' in confirm)) {
    return undefined
  }
  const condition = confirm.stock.condition
  return condition?.mode === 'set' ? condition.value : undefined
}

/**
 * The proposed values as their outcomes use them: an accepted value that `fills` its field is no
 * longer proposed; one that fills nothing (an unstarted Part's) stays as it was; any other agent
 * value says how it is used.
 */
export function usedValues(
  outcomes: readonly FieldOutcome[],
  values: readonly RecordProposedValueDto[],
  fills: (value: RecordProposedValueDto) => boolean,
): RecordProposedValueDto[] {
  return values.flatMap((value) => {
    const outcome = value.state === 'proposed' ? outcomeFor(outcomes, value) : undefined
    if (!outcome || outcome.used === 'blank') {
      return [value]
    }
    if (outcome.used === 'accepted') {
      return fills(value) ? [] : [value]
    }
    if (value.field !== 'mpn') {
      return [{ ...value, ...fieldsOf(outcome) } as RecordProposedValueDto]
    }
    const maker = value.manufacturer && pairFields(outcomes, 'manufacturer')
    return [
      {
        ...value,
        ...pairFields(outcomes, 'mpn'),
        ...(maker && ['provisional', 'held', 'shown'].includes(maker.used)
          ? { manufacturer: { ...value.manufacturer, ...maker } }
          : {}),
      } as RecordProposedValueDto,
    ]
  })
}

/** The agents' MPN and manufacturer for a lot, each with its evidence and how the lot uses it. */
export function lotIdentity(outcomes: readonly FieldOutcome[]): BatchRecordDto['identity'] {
  const identity: NonNullable<BatchRecordDto['identity']> = {}
  for (const name of ['mpn', 'manufacturer'] as const) {
    const field = outcomes.find((item) => item.field.key === name)?.field
    const use = pairFields(outcomes, name)
    if (field?.determined && field.text && use && use.used !== 'blank') {
      identity[name] = {
        value: field.text,
        step: field.step,
        proposal_id: field.proposal_id,
        ...field.said,
        ...use,
      } as NonNullable<typeof identity.mpn>
    }
  }
  return identity.mpn || identity.manufacturer ? identity : undefined
}

/** Each asked field's line under its row. */
export function askedLines(outcomes: readonly FieldOutcome[]): BatchRecordDto['asked'] {
  const lines = outcomes
    .filter((item) => item.outcome.asked)
    .map((item) => ({
      field: item.field.field as AskingField,
      line: item.outcome.holds
        ? item.outcome.holds.stages
          ? ('holds_stages' as const)
          : ('holds_approval' as const)
        : ('question' as const),
    }))
  return lines.length ? lines : undefined
}

function list(fields: readonly AskingField[]) {
  const words = fields.map((field) => FIELD_WORDS[field])
  return words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0]
}

/** An agent value a review binds to: what it is and how it is used, not which output gave it. */
export interface AgentValueUse {
  key: string
  value: string
  used: 'accepted' | 'provisional'
}

/** By key, so an output that gives the same values in another order changes nothing. */
const valueUses = (outcomes: readonly FieldOutcome[]): AgentValueUse[] =>
  outcomes
    .flatMap(({ field, outcome }) =>
      outcome.from === 'agent' && (outcome.used === 'accepted' || outcome.used === 'provisional')
        ? [{ key: field.key, value: field.text, used: outcome.used }]
        : [],
    )
    .sort((left, right) => left.key.localeCompare(right.key))

/** The agent values a Part's review binds to: its first lot's, but for the stock item's own. */
export const partAgentValues = (outcomes: readonly FieldOutcome[]) =>
  valueUses(outcomes.filter(({ field }) => !STOCK_KEYS.has(field.key)))

/**
 * What a `/7` lot's agent values do to its review and plan: the values that fill a field (bound by
 * the lot's review facts, without their proposals, so a republish that keeps them keeps the
 * review), the accepted estimate to plan as its quantity, and the fields that block approval.
 */
export interface LotAgentUse {
  values: AgentValueUse[]
  quantity?: string
  held: AskingField[]
  unconfirmed: AskingField[]
}

export function lotAgentUse(outcomes: readonly FieldOutcome[]): LotAgentUse | undefined {
  const agent = outcomes.filter((item) => item.outcome.from === 'agent')
  const values = valueUses(outcomes)
  const quantity = agent.find(
    (item) => item.field.key === 'quantity' && item.outcome.used === 'accepted',
  )?.field.text
  const held = agent
    .filter((item) => item.outcome.used === 'held')
    .map((item) => item.field.field as AskingField)
  const unconfirmed = agent.filter(needsConfirming).map((item) => item.field.field as AskingField)
  if (!values.length && !held.length && !unconfirmed.length) {
    return undefined
  }
  return { values, ...(quantity !== undefined ? { quantity } : {}), held, unconfirmed }
}

/**
 * Review's two `/7` issues for a lot (design D8), the one to settle first leading: held values ask
 * before approval, and provisional values in fields that ask are confirmed or replaced.
 */
export function agentIssues(use: LotAgentUse | undefined) {
  const issues: { code: 'field_unanswered' | 'value_unconfirmed'; detail: string }[] = []
  if (use?.held.length) {
    issues.push({
      code: 'field_unanswered',
      detail: `Answer the ${use.held.length > 1 ? 'questions' : 'question'} about this lot’s ${list(use.held)} before approving it.`,
    })
  }
  if (use?.unconfirmed.length) {
    const fields = use.unconfirmed
    issues.push({
      code: 'value_unconfirmed',
      detail:
        fields.length > 1
          ? `Confirm or replace the lot’s ${fields.length} unconfirmed values (${list(fields)}) before approving them.`
          : `Confirm or replace the lot’s unconfirmed ${list(fields)} before approving it.`,
    })
  }
  return issues
}
