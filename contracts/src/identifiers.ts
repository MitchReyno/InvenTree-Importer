/** Identifier comparison as Match does it, for the records projection and the sources summary. */

/** Part numbers compare as Match compares them: NFKC, upper case, whitespace removed. */
export function partNumber(value: string) {
  return value.normalize('NFKC').toUpperCase().replace(/\s+/gu, '')
}

const LEGAL_SUFFIXES = new Set([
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
  'bv',
  'plc',
  'semiconductor',
  'semiconductors',
  'electronics',
])

function companyWords(name: string) {
  const words = name
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
  while (words.length > 1 && LEGAL_SUFFIXES.has(words[words.length - 1])) {
    words.pop()
  }
  return words.join(' ')
}

// TODO(#1061): Match's copy in match/keys.ts drops more suffixes and joins words without spaces.
/** Match's company rule: equal, or one starting the other from three characters. */
export function companiesAgree(left: string, right: string) {
  const a = companyWords(left)
  const b = companyWords(right)
  if (!a || !b) {
    return false
  }
  if (a === b) {
    return true
  }
  const [shorter, longer] = a.length < b.length ? [a, b] : [b, a]
  return shorter.length >= 3 && longer.startsWith(shorter)
}
