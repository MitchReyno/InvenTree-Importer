import {
  isPlaceholderSku,
  partNumber,
  sameValue,
  shownSku,
  type BoughtAsDto,
  type LotBoughtAsDto,
} from '@invimport/contracts'

export type BoughtAsRead = Extract<LotBoughtAsDto, { state: 'read' }>
type Option = BoughtAsRead['options'][number]

export const MADE_UP = 'Placeholder: the supplier gave no number, so this one was made up.'

export const NO_NUMBER = 'This lot has no number'

const packText = (pack: string) => (pack === '1' ? 'single pieces' : `packs of ${pack}`)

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

const NONE: BoughtAsDto = { no_number: true }

/** The option a choice names. One made by number stays it once a round has made the record. */
function optionOf({ options }: BoughtAsRead, choice: BoughtAsDto | null): Option | undefined {
  if (choice && 'number' in choice) {
    const alike = options.filter(({ number }) => partNumber(number) === partNumber(choice.number))
    return alike.find(({ number }) => number === choice.number) ?? alike[0]
  }
  return options.find((option) => sameValue(option.choice, choice))
}

/** The picker's value for a choice, which names the option it is of while there is one. */
export const pickedValue = (read: BoughtAsRead, choice: BoughtAsDto | null) =>
  boughtAsValue(optionOf(read, choice)?.choice ?? choice)

/** What the operator can say the lot was bought as, in the picker's own form. */
export function boughtAsChoices({ options }: BoughtAsRead) {
  const parts = options.map(({ choice, number, pack_size: pack, from_other_lot: other }) => ({
    choice,
    value: boughtAsValue(choice),
    label: `${shownSku(number)} · ${other ? 'added with another lot' : packText(pack)}`,
  }))
  return [...parts, { choice: NONE, value: boughtAsValue(NONE), label: NO_NUMBER }]
}

/** Whether there is anything to say: the lot isn't settled, or could be something else. */
export function offersChoice({ basis, outcome, options, chosen }: BoughtAsRead) {
  if (outcome === 'not_purchaseable') {
    return chosen !== null || basis.numbers.length > 0
  }
  const asks = outcome === 'unclear' || outcome === 'missing' || outcome === 'gone'
  const several = options.length > 1 || options.some((option) => option.from_other_lot)
  return chosen !== null || asks || several
}

function listed(numbers: readonly string[]) {
  const shown = numbers.slice(0, 2).map((number) => `“${shownSku(number)}”`)
  const more = numbers.length - shown.length
  return more ? `${shown.join(', ')} and ${more} more` : shown.join(' and ')
}

/** What the lot goes on the order as, or why that isn't known yet. */
export function boughtAsText(read: BoughtAsRead) {
  const { basis, chosen, found, options, outcome, supplier_name: supplier } = read
  const own = chosen && 'no_number' in chosen ? [] : basis.numbers
  const number = own.length
    ? `This lot’s part number is ${listed(own)}`
    : 'This lot has no part number'
  // What happens to the lot while its supplier part is still another lot's to add.
  const settled = own.length || (chosen && !('no_number' in chosen))
  const before = settled ? 'this lot has to wait' : 'batch settings decide'
  const has = listed(options.map((option) => option.number))
  switch (outcome) {
    case 'found': {
      const option = optionOf(read, found)!
      const as = `${listed([option.number])} from ${supplier}`
      if (!option.from_other_lot) {
        return `It goes on the order as ${as}.`
      }
      return `Prepared with the lot that adds it, or after, it goes on the order as ${as}. Before that, ${before}.`
    }
    case 'unclear':
      return options.some((option) => option.from_other_lot)
        ? `${number}, and another lot adds ${has} from ${supplier} to its Part. Choose which one it was bought as. Before one is added, ${before}.`
        : `${number}, and its Part has ${has} from ${supplier}. Choose which one it was bought as.`
    case 'missing':
      return `${number}, and its Part has none from ${supplier}. Add it to the Part, or say that the lot has no number.`
    case 'none':
      return `${number}, and its Part has none from ${supplier}. Batch settings decide what such lots go on the order as.`
    case 'not_purchaseable':
      return `InvenTree doesn’t have this lot’s Part as purchaseable, so it takes no supplier part from ${supplier} for it. Change that there first.`
    case 'gone':
      return `What was chosen for this lot is no longer one of its Part’s from ${supplier}. Choose again.`
  }
}

/** Whether the lot goes on the order under a number the app made up. */
export function usesPlaceholder(read: BoughtAsRead) {
  const option = optionOf(read, read.found)
  return option !== undefined && isPlaceholderSku(option.number)
}
