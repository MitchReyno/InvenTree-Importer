import { PARAMETER_VALUE_MAX_CHARACTERS, validParameterFillValue } from '@invimport/contracts'
import { readsAsHtml, storedText } from './stored-text.ts'

/** What a parameter template restricts its values to. */
export interface TemplateValues {
  checkbox: boolean
  /** The values it takes; empty when it takes any. */
  choices: string[]
  /** What it is measured in; null when it isn't. */
  units: string | null
  /** Its choices come from a selection list, which the template's own read doesn't give. */
  selectionList: boolean
}

/** Why InvenTree wouldn't store a value exactly as approved. */
export type ValueRefusal = 'text' | 'checkbox' | 'choices' | 'units' | 'selection_list'

/** A template detail's rules, or null when it doesn't state them. */
export function templateValues(row: Record<string, unknown>): TemplateValues | null {
  const { checkbox, choices, units, selectionlist } = row
  if (typeof checkbox !== 'boolean' || (choices !== null && typeof choices !== 'string')) {
    return null
  }
  if (selectionlist === undefined || (units !== null && typeof units !== 'string')) {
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
    selectionList: selectionlist !== null,
  }
}

/** Whether InvenTree stores the text as it is, without trimming, cleaning or refusing it. */
export function storesExactly(text: string) {
  return text !== '' && text === storedText(text) && !readsAsHtml(text)
}

/**
 * Whether `Parameter.clean` refuses a value (common/models.py in InvenTree 1.7.8): it takes only a
 * listed choice, in the same case, and one it can convert to the template's units. Its conversion
 * isn't repeated here, so only a value with no number is known not to convert.
 * TODO(#1380): a value with a number that doesn't convert, such as `5 typ`, isn't caught here.
 */
function cleanRefusal({ choices, units }: TemplateValues, value: string) {
  if (choices.length > 0 && !choices.includes(value)) {
    return 'choices'
  }
  return units !== null && !/\p{N}/u.test(value) ? 'units' : null
}

/**
 * Why a template wouldn't store a value as approved, or null. `Parameter.save` rewrites a
 * checkbox's value to `True` or `False` (common/models.py in InvenTree 1.7.8).
 */
export function valueRefusal(template: TemplateValues, value: string): ValueRefusal | null {
  if (!storesExactly(value)) {
    return 'text'
  }
  if (template.selectionList) {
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

/**
 * Why a template wouldn't take the value of a new parameter, or null. Any word InvenTree reads will
 * do for a checkbox.
 * TODO(#1596): a selection list's choices and a rule that values are unique aren't checked.
 */
export function newValueRefusal(template: TemplateValues, value: string) {
  if (template.checkbox) {
    const words = [...CHECKBOX_WORDS.values()].flat()
    return words.includes(value.toLowerCase()) ? null : 'checkbox'
  }
  return cleanRefusal(template, value)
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
