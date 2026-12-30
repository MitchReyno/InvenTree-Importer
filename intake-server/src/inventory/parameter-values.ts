import { PARAMETER_VALUE_MAX_CHARACTERS, validParameterFillValue } from '@invimport/contracts'
import { readsAsHtml, storedText } from './stored-text.ts'
import { LIST_SEARCH_MAX_CHARACTERS } from './transport.ts'

/** What a parameter template restricts its values to. */
export interface TemplateValues {
  checkbox: boolean
  /** The values it takes; empty when it takes any. */
  choices: string[]
  /** What it is measured in; null when it isn't. */
  units: string | null
  /** The PK of the selection list its choices come from in place of `choices`, or null. */
  selectionList: string | null
  /** Which records' values a new one must differ from. */
  unique: 'none' | 'parts' | 'all'
}

/** Why InvenTree wouldn't store a value exactly as approved. */
export type ValueRefusal = 'text' | 'checkbox' | 'choices' | 'units' | 'selection_list'

/** `ParameterTemplate.UniqueOptions` (common/models.py in InvenTree 1.7.8). A Part's is its model. */
const UNIQUE = new Map<unknown, TemplateValues['unique']>([
  [0, 'none'],
  [1, 'parts'],
  [2, 'all'],
])

/** A template detail's rules, or null when it doesn't state them. */
export function templateValues(row: Record<string, unknown>): TemplateValues | null {
  const { checkbox, choices, units, selectionlist } = row
  // An InvenTree without the rule doesn't state it.
  const unique = UNIQUE.get(row.unique === undefined ? 0 : row.unique)
  if (typeof checkbox !== 'boolean' || (choices !== null && typeof choices !== 'string')) {
    return null
  }
  if (units !== null && typeof units !== 'string') {
    return null
  }
  const listed = Number.isSafeInteger(selectionlist) && Number(selectionlist) > 0
  if (!unique || (selectionlist !== null && !listed)) {
    return null
  }
  return {
    checkbox,
    // `ParameterTemplate.get_choices` (common/models.py in InvenTree 1.5.0).
    choices: (choices ?? '')
      .split(',')
      .map((choice) => choice.trim())
      .filter((choice) => choice !== ''),
    units: units || null,
    selectionList: selectionlist === null ? null : String(selectionlist),
    unique,
  }
}

/** Whether InvenTree stores the text as it is, without trimming, cleaning or refusing it. */
export function storesExactly(text: string) {
  return text !== '' && text === storedText(text) && !readsAsHtml(text)
}

/**
 * Whether `Parameter.clean` refuses a value (common/models.py in InvenTree 1.7.8): it takes only a
 * listed choice, in the same case, and one it can convert to the template's units. A selection list
 * replaces the choices (`get_choices`), even an empty one. Its conversion isn't repeated here, so
 * only a value with no number is known not to convert.
 * TODO(#1380): a value with a number that doesn't convert, such as `5 typ`, isn't caught here.
 */
function cleanRefusal({ choices, units, selectionList }: TemplateValues, value: string) {
  if (selectionList === null && choices.length > 0 && !choices.includes(value)) {
    return 'choices'
  }
  return units !== null && !/\p{N}/u.test(value) ? 'units' : null
}

/**
 * Why a template wouldn't store a value as approved, or null. `Parameter.save` rewrites a
 * checkbox's value to `True` or `False` (common/models.py in InvenTree 1.7.8).
 * TODO(#1631): a value the template takes only once isn't looked for on other Parts.
 */
export function valueRefusal(template: TemplateValues, value: string): ValueRefusal | null {
  if (!storesExactly(value)) {
    return 'text'
  }
  if (template.selectionList !== null) {
    return 'selection_list'
  }
  if (template.checkbox) {
    return value === 'True' || value === 'False' ? null : 'checkbox'
  }
  return cleanRefusal(template, value)
}

/** The words InvenTree reads as each of a checkbox's values (`str2bool`, InvenTree/helpers.py). */
const CHECKBOX_WORDS = new Map<unknown, readonly string[]>([
  ['True', ['1', 'y', 'yes', 't', 'true', 'ok', 'on']],
  ['False', ['0', 'n', 'no', 'none', 'f', 'false', 'off']],
])

/**
 * Whether a parameter InvenTree 1.5.0 answers holds the value sent. A checkbox's is stored as
 * `True` or `False` (`Parameter.save`, common/models.py), whichever word was sent for it. It also
 * stores `False` for a word it doesn't know, which isn't what was sent.
 */
export function holdsValue(parameter: Record<string, unknown>, sent: string) {
  const { data, template_detail: template } = parameter
  if (data === sent) {
    return true
  }
  const checkbox = (template as { checkbox?: unknown } | null | undefined)?.checkbox === true
  return checkbox && (CHECKBOX_WORDS.get(data) ?? []).includes(sent.toLowerCase())
}

/** A new value as InvenTree stores it, which is what it compares the next one with. */
export function valueStored({ checkbox }: Pick<TemplateValues, 'checkbox'>, value: string) {
  if (!checkbox) {
    return value
  }
  return CHECKBOX_WORDS.get('True')!.includes(value.toLowerCase()) ? 'True' : 'False'
}

/**
 * Why a template wouldn't take the value of a new parameter, or null, as far as its own read says.
 * Any word InvenTree reads will do for a checkbox.
 */
export function newValueRefusal(template: TemplateValues, value: string) {
  if (template.checkbox) {
    const words = [...CHECKBOX_WORDS.values()].flat()
    return words.includes(value.toLowerCase()) ? null : 'checkbox'
  }
  return cleanRefusal(template, value)
}

/** One character's capital, as a database's `UPPER` gives it: `µ` and `μ` share one, `ß` has none. */
function capital(character: string) {
  const upper = character.toUpperCase()
  return [...upper].length === 1 ? upper : character
}

/** A value of a template with units as its number and the unit written after it, or null. */
function quantity(units: string, value: string) {
  const [, digits, written] =
    /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(.*?)\s*$/i.exec(value) ?? []
  return digits === undefined ? null : { number: Number(digits), unit: written || units }
}

/** Whether a number is in the range InvenTree counts as another (`numeric_range`, conversion.py). */
function withinRange(held: number, wanted: number) {
  const tolerance = Math.abs(wanted) * 1e-9
  return held >= wanted - tolerance && held <= wanted + tolerance
}

/**
 * Whether a template that takes each value once counts two as the same
 * (`Parameter.validate_uniqueness`, common/models.py in InvenTree 1.7.8). It ignores case, but for
 * a template with units it compares the converted numbers, where `m` and `M` differ, and takes two as
 * one within a billionth (`numeric_range`, InvenTree/conversion.py). It says so only
 * of numbers with the unit written alike: only InvenTree converts units and knows their other names.
 */
export function sameUniqueValue(
  { units }: Pick<TemplateValues, 'units'>,
  held: string,
  wanted: string,
) {
  if (held === wanted) {
    return true
  }
  if (units !== null) {
    const [a, b] = [quantity(units, held), quantity(units, wanted)]

    return a !== null && b !== null && a.unit === b.unit && withinRange(a.number, b.number)
  }

  const folded = (value: string) => [...value].map(capital).join('')

  return folded(held) === folded(wanted)
}

/**
 * Text that finds every value `sameUniqueValue` counts as this one, or '' when none is safe to
 * send. InvenTree splits a search at spaces and commas, reads quotes, and wants each piece
 * somewhere in the value (`search_smart_split`, rest_framework/filters.py). No text is in every way to
 * write one number, so for a template with units that is every value it has.
 */
export function valueSearch({ units }: Pick<TemplateValues, 'units'>, value: string) {
  if (units !== null) {
    return ''
  }
  const plain = value.replace(/["'\\,\s]+/g, ' ').trim()
  return [...plain].slice(0, LIST_SEARCH_MAX_CHARACTERS).join('').trim()
}

/** Whether InvenTree keeps this new parameter value as it is, before its template's own rules. */
export function validChangedValue(value: unknown): value is string {
  return validParameterFillValue(value) && storesExactly(value)
}

/** Whether a parameter holds a value a change may replace; an empty one is a gaps fill. */
export function populatedValue(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    [...value].length <= PARAMETER_VALUE_MAX_CHARACTERS
  )
}
