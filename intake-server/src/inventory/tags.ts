import { inventreeTagKey } from '@invimport/contracts'

const MAX_TAG_NAME_LENGTH = 100
const MAX_APPROVED_TAGS = 32

/** Native tag names are case-insensitive; only unambiguous ASCII aliases are normalized locally. */
function asciiTagKey(value: string) {
  return /^[\x20-\x7e]+$/.test(value) ? value.toLowerCase() : null
}

function validTagName(name: string) {
  // Counted by character, as Capture's limit and InvenTree's column are.
  const fits = [...name].length <= MAX_TAG_NAME_LENGTH
  return Boolean(name.trim()) && fits && !/[\x00-\x1f\x7f]/.test(name)
}

export function approvedTagNamesValid(names: readonly string[]) {
  const keys = new Set<string>()
  for (const name of names) {
    if (!validTagName(name)) {
      return false
    }
    const key = asciiTagKey(name) ?? name
    if (keys.has(key)) {
      return false
    }
    keys.add(key)
  }
  return names.length <= MAX_APPROVED_TAGS
}

/** Whether an item holds exactly these tags, in any order and case. */
export function tagSetsMatch(planned: readonly string[], observed: readonly string[]) {
  const keys = (tags: readonly string[]) => new Set(tags.map(inventreeTagKey))

  const expected = keys(planned)
  const held = keys(observed)
  return expected.size === held.size && [...expected].every((tag) => held.has(tag))
}

export function approvedTagsPresent(
  requested: readonly string[],
  observed: unknown,
): observed is string[] {
  if (!Array.isArray(observed)) {
    return false
  }
  const observedNamesValid = observed.every(
    (name) => typeof name === 'string' && validTagName(name),
  )
  if (!observedNamesValid) {
    return false
  }
  const held = new Set(observed.map(inventreeTagKey))
  return requested.every((name) => held.has(inventreeTagKey(name)))
}
