import type { AgentDecisionSettingsDto } from './agents.ts'
import { fieldBasis, type AskedSteps } from './field-basis.ts'
import {
  ASKING_FIELDS,
  FIELD_QUESTION_READ_AS_MAX_CHARACTERS,
  FIELD_QUESTION_READ_AS_MAX_ENTRIES,
  type AskingField,
  type FieldQuestionDto,
} from './field-questions.ts'
import type { LotField, LotFieldValue } from './lot-fields.ts'
import {
  QUESTION_OPTION_DETAIL_MAX_CHARACTERS,
  QUESTION_OPTION_LABEL_MAX_CHARACTERS,
  QUESTION_STEP_PROMPT_MAX_CHARACTERS,
  type FieldQuestionFigureDto,
} from './processing.ts'
import { valueOutcome } from './value-outcome.ts'

type Step = FieldQuestionDto['step']

/** A choice offers two to six values (`QuestionStepAnswer`). */
const CHOICE_MAX_OPTIONS = 6

const FIELD_NAMES: Record<AskingField, string> = {
  mpn: 'MPN',
  manufacturer: 'manufacturer',
  quantity: 'quantity',
  packaging: 'packaging',
  date_code: 'date code',
  condition: 'condition',
}

const LEVEL_NAMES = { high: 'High', medium: 'Medium', low: 'Low' } as const

/** A field's question with the values its options and typed answer stand for. */
export interface AskedField {
  question: FieldQuestionDto
  /** The model's values in option order: an option's ID is its index here. */
  values: readonly LotFieldValue[]
}

/**
 * Text cut to `max` UTF-16 units with an ellipsis, never inside a character, so it passes both
 * the contract's code-point limit and a check that counts units. Control characters become spaces
 * and a lone surrogate the replacement character, so no unit serializes to more than three bytes.
 */
export function clipText(raw: string, max: number) {
  const text = raw
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '\ufffd')
  if (text.length <= max) {
    return text
  }
  let kept = ''
  for (const character of text) {
    if (kept.length + character.length + 1 > max) {
      break
    }
    kept += character
  }
  return `${kept}…`
}

/** The values a field's question can name, in the model's order: its value, candidates, alternatives. */
export function fieldValues(field: LotField): LotFieldValue[] {
  return [...(field.determined ? [field] : []), ...(field.candidates ?? []), ...field.alternatives]
}

function optionDetail(value: LotFieldValue) {
  const parts = [
    ...(value.confidence ? [LEVEL_NAMES[value.confidence]] : []),
    `${value.sources} ${value.sources === 1 ? 'source' : 'sources'}`,
  ]
  const summary = parts.join(', ')
  const detail = value.reason ? `${summary}. ${value.reason}` : summary
  return clipText(detail, QUESTION_OPTION_DETAIL_MAX_CHARACTERS)
}

function assumption(field: LotField, settings: AgentDecisionSettingsDto) {
  const used = valueOutcome(field, settings).used
  if (used === 'held') {
    return 'Held until answered'
  }
  if (used === 'provisional' && field.determined && field.editable) {
    return `Uses ${clipText(field.text, QUESTION_OPTION_LABEL_MAX_CHARACTERS)} until answered`
  }
  return 'Left blank until answered'
}

const IDENTITY_FIELDS: ReadonlySet<string> = new Set(['mpn', 'manufacturer'])

/**
 * The full values an identity question's answer is prefilled from: its options' and the agent's,
 * each only when the identity edit takes it.
 */
function identityValues(fields: readonly LotField[], step: Step, values: readonly LotFieldValue[]) {
  const current = (name: 'mpn' | 'manufacturer') => {
    const field = fields.find((item) => item.key === name)
    return field?.determined && field.editable && field.text ? { [name]: field.text } : {}
  }

  const own = current('manufacturer')
  const asked = fields.find((item) => item.key === 'mpn')

  const optionOf = (value: LotFieldValue) => ({
    value: value.text,
    // The agent's own MPN goes with its own manufacturer, wherever each was read.
    ...(value === asked ? own : value.manufacturer ? { manufacturer: value.manufacturer } : {}),
  })

  const options =
    step.answer.kind === 'choice'
      ? step.answer.options.map((option) => optionOf(values[Number(option.id)]))
      : []
  return { identity: { options, ...current('mpn'), ...own } }
}

/**
 * The manufacturers an MPN question leaves unfilled because the identity edit refuses them, when no
 * manufacturer question names them.
 */
function unfilledMakers(asked: readonly LotField[], fields: readonly LotField[]) {
  const maker = fields.find((item) => item.key === 'manufacturer')
  return maker && !asked.includes(maker)
    ? fieldValues(maker)
        .filter((value) => !value.editable)
        .map((value) => `manufacturer ${value.text}`)
    : []
}

/**
 * The step and what the agent read but the step doesn't offer, with `unfilled`, as the question's
 * `read_as`.
 */
function stepOf(
  field: LotField,
  settings: AgentDecisionSettingsDto,
  prompt: string,
  unfilled: readonly string[],
) {
  const values = fieldValues(field)
  const offered = values
    .map((value, index) => ({ value, index }))
    .filter(({ value }) => value.editable && value.text.trim() !== '')
  const base = { id: field.field, prompt, assumption: assumption(field, settings) }
  let step: Step
  let named: LotFieldValue[]
  if (offered.length >= 2) {
    const options = offered.slice(0, CHOICE_MAX_OPTIONS).map(({ value, index }) => {
      const kept = field.determined && index === 0
      return {
        id: String(index),
        label: clipText(
          kept ? `Keep ${value.text}` : value.text,
          QUESTION_OPTION_LABEL_MAX_CHARACTERS,
        ),
        detail: optionDetail(value),
      }
    })
    // A count can always be one the evidence doesn't give.
    const typed =
      field.field === 'quantity' ||
      offered.length > CHOICE_MAX_OPTIONS ||
      field.question?.free_text === true ||
      !field.determined
    step = { ...base, answer: { kind: 'choice', options, other: typed } }
    named = values.filter((value) => !value.editable || value.text.trim() === '')
  } else {
    step = { ...base, answer: { kind: field.field === 'quantity' ? 'number' : 'text' } }
    named = values
  }
  // What the agent read: a text value as given, not the stock status it maps to.
  const texts = named
    .map((value) => (typeof value.value === 'string' ? value.value : value.text).trim())
    .concat(unfilled)
    .filter((text) => text !== '')
    .map((text) => clipText(text, FIELD_QUESTION_READ_AS_MAX_CHARACTERS))
  // Long names can be the same once cut.
  const readAs = [...new Set(texts)].slice(0, FIELD_QUESTION_READ_AS_MAX_ENTRIES)
  return { step, readAs, values }
}

/**
 * The questions a lot shows: one for each field the rule marks as asked, worked out from the model
 * each time it is read. `figures` gives each field's material figures as the server projects them.
 */
export function fieldQuestions(
  lotId: string,
  fields: readonly LotField[],
  settings: AgentDecisionSettingsDto,
  figures?: (field: AskingField) => FieldQuestionFigureDto[] | undefined,
): AskedField[] {
  const asked = fields.filter(
    (field): field is LotField & { field: AskingField } =>
      (ASKING_FIELDS as readonly string[]).includes(field.field) &&
      field.key === field.field &&
      valueOutcome(field, settings).asked,
  )
  const worked = asked.map((field) => {
    const prompt = clipText(
      field.question?.prompt ?? `What is the lot’s ${FIELD_NAMES[field.field]}?`,
      QUESTION_STEP_PROMPT_MAX_CHARACTERS,
    )
    const unfilled = field.field === 'mpn' ? unfilledMakers(asked, fields) : []
    return { field, prompt, ...stepOf(field, settings, prompt, unfilled) }
  })
  const steps: AskedSteps = Object.fromEntries(worked.map((item) => [item.field.field, item.step]))
  return worked.map(({ field, prompt, step, readAs, values }) => {
    const shown = figures?.(field.field)
    const identity = IDENTITY_FIELDS.has(field.field) ? identityValues(fields, step, values) : {}
    const question: FieldQuestionDto = {
      lot_id: lotId,
      field: field.field,
      prompt,
      ...(readAs.length ? { read_as: readAs } : {}),
      step,
      ...(shown?.length ? { figures: shown } : {}),
      ...identity,
      basis: fieldBasis(lotId, fields, field.field, steps),
    }
    return { question, values }
  })
}

/** The facts that ask when doubtful, and so show their question material. */
export const MATERIAL_FACTS = ['quantity', 'packaging', 'date_code', 'condition'] as const
