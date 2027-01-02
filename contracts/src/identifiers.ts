import type { MatchKeyDto } from './match.ts'

/** Match's identifier comparison, shared by Match, the records projection and the sources summary. */

/**
 * Part numbers compare as Match compares them: NFKC, upper case, whitespace removed. Punctuation
 * is kept, since `1N4148W-7-F` and `1N4148W7F` can be different orderable parts.
 */
export function partNumber(value: string) {
  return value.normalize('NFKC').toUpperCase().replace(/\s+/gu, '')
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

/** A company name's case-folded words. */
const nameWords = (name: string) =>
  name
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)

/** A company name's case-folded words, without trailing legal or trade suffixes. */
export function companyWords(name: string) {
  const words = nameWords(name)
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

/**
 * Two names for one company: the same words, but for endings such as "Corporation" that one leaves
 * out. Stricter than `companiesAgree`, for which "National Semiconductor" agrees with "National
 * Instruments".
 */
export function sameCompanyName(left: string, right: string) {
  const [shorter, longer] = [nameWords(left), nameWords(right)].sort((a, b) => a.length - b.length)
  return (
    shorter.length > 0 &&
    shorter.every((word, index) => word === longer[index]) &&
    longer.slice(shorter.length).every((word) => COMPANY_SUFFIXES.has(word))
  )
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
 * Whether Match's latest search already searched every confirmed identifier as strongly as the
 * operator confirmed it: an MPN with an agreeing maker, and a SKU. A maker the operator adds to a
 * weak MPN, or a SKU never searched, changes the keys a search uses, so it isn't
 * covered. Nor is a SKU that is only a house number with nothing else to search by.
 */
export function confirmedSearched(
  confirmed: readonly MatchKeyDto[],
  searched: readonly MatchKeyDto[],
) {
  return confirmed.every((key) => {
    if (key.kind === 'mpn') {
      return searched.some(
        (other) =>
          other.kind === 'mpn' &&
          partNumber(other.mpn) === partNumber(key.mpn) &&
          (key.manufacturer === undefined ||
            (other.manufacturer !== undefined &&
              companiesAgree(key.manufacturer, other.manufacturer))),
      )
    }
    if (key.kind === 'sku') {
      return searched.some(
        (other) =>
          other.kind === 'sku' &&
          (strongKey(other) || searched.some(strongKey)) &&
          partNumber(other.sku) === partNumber(key.sku),
      )
    }
    return true
  })
}
