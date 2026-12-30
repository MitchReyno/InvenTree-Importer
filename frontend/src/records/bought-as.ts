import {
  isPlaceholderSku,
  sameValue,
  shownSku,
  type BoughtAsDto,
  type LotBoughtAsDto,
} from '@invimport/contracts'

export type BoughtAsRead = Extract<LotBoughtAsDto, { state: 'read' }>
type Option = BoughtAsRead['options'][number]

export const MADE_UP = 'Placeholder: the supplier gave no number, so this one was made up.'

export const NO_NUMBER = 'This lot has no number'

/** A choice as a picker's value, with nothing chosen as the empty one. */
export function boughtAsValue(choice: BoughtAsDto | null) {
  if (choice === null) {
    return ''
  }
  if ('pk' in choice) {
    return `pk:${choice.pk}`
  }
  return 'number' in choice ? `number:${choice.number}` : 'none'
}

/** What the operator can say the lot was bought as, in the picker's own form. */
export function boughtAsChoices({ options }: BoughtAsRead) {
  const parts = options.map(({ choice, number, pack_size: pack }) => ({
    choice,
    value: boughtAsValue(choice),
    label: `${shownSku(number)} · ${pack === '1' ? 'single pieces' : `packs of ${pack}`}`,
  }))
  const none: BoughtAsDto = { no_number: true }
  return [...parts, { choice: none, value: boughtAsValue(none), label: NO_NUMBER }]
}

/** Whether there is anything to say: the Part has several, or the lot's number is none of them. */
export const offersChoice = ({ outcome, options, chosen }: BoughtAsRead) =>
  chosen !== null || outcome === 'unclear' || outcome === 'missing' || options.length > 1

function listed(numbers: readonly string[]) {
  const shown = numbers.slice(0, 2).map((number) => `“${shownSku(number)}”`)
  const more = numbers.length - shown.length
  return more ? `${shown.join(', ')} and ${more} more` : shown.join(' and ')
}

const optionOf = ({ options }: BoughtAsRead, choice: BoughtAsDto | null): Option | undefined =>
  options.find((option) => sameValue(option.choice, choice))

/** What the lot goes on the order as, or why that isn't known yet. */
export function boughtAsText(read: BoughtAsRead) {
  const { basis, chosen, found, options, outcome, supplier_name: supplier } = read
  const own = chosen && 'no_number' in chosen ? [] : basis.numbers
  const number = own.length
    ? `This lot’s part number is ${listed(own)}`
    : 'This lot has no part number'
  const lost =
    chosen && !('no_number' in chosen) && !optionOf(read, chosen)
      ? `The one chosen before is no longer on the Part. `
      : ''
  switch (outcome) {
    case 'found':
      return `It goes on the order as ${listed([optionOf(read, found)!.number])} from ${supplier}.`
    case 'unclear': {
      const has = listed(options.map((option) => option.number))
      return `${lost}${number}, and its Part has ${has} from ${supplier}. Choose which one it was bought as.`
    }
    case 'missing':
      return `${lost}${number}, and its Part has none from ${supplier}. Add it to the Part, or say that the lot has no number.`
    case 'none':
      return `${lost}${number}, and its Part has none from ${supplier}. Batch settings decide what such lots go on the order as.`
  }
}

/** Whether the lot goes on the order under a number the app made up. */
export function usesPlaceholder(read: BoughtAsRead) {
  const option = optionOf(read, read.found)
  return option !== undefined && isPlaceholderSku(option.number)
}
