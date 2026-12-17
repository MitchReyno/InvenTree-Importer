'use strict'

// The register: what the checker cannot read from the code. Entry points with the test that
// starts each, `tested-by` links, the query helpers the SQL trigger lists, the hand-written
// transport files, and the core flows with the tests that prove each. Kept by hand. See
// TESTING.md, "What a change ships".

const { existsSync, readFileSync } = require('node:fs')
const { join } = require('node:path')

const REGISTER = 'tooling/test-obligations/register.json'

const UNKNOWN_LIST = 'is not a list the checker knows'

const FLOW_SIDES = ['server', 'ui']
const RETIRED_SIDES = [...FLOW_SIDES, 'process']
const FLOW_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

const isText = (value) => typeof value === 'string' && value.trim() !== ''
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
const hasOnly = (item, names) => Object.keys(item).every((name) => names.includes(name))

/** Whether a value is a list of strings in order, none of them twice. */
function isSortedTexts(value) {
  return (
    Array.isArray(value) &&
    value.every(isText) &&
    value.every((text, index) => index === 0 || value[index - 1] < text)
  )
}

/** Whether an item is an object that holds exactly these fields, each a string. */
const record = (fields) => (item) =>
  isObject(item) &&
  Object.keys(item).length === fields.length &&
  fields.every((name) => isText(item[name]))

function isFlow(item) {
  if (!isObject(item) || !hasOnly(item, ['id', 'name', 'specs', 'process', ...FLOW_SIDES])) {
    return false
  }
  const sides = FLOW_SIDES.filter((side) => Object.hasOwn(item, side))
  return (
    isText(item.id) &&
    FLOW_ID.test(item.id) &&
    isText(item.name) &&
    isSortedTexts(item.specs) &&
    item.specs.length > 0 &&
    typeof item.process === 'boolean' &&
    // Only a server side can cross a process.
    (!item.process || sides.includes('server')) &&
    sides.length > 0 &&
    sides.every((side) => isSortedTexts(item[side]))
  )
}

function isRetiredFlow(item) {
  const fields = ['id', 'reason', 'replacedBy']
  if (!isObject(item) || !hasOnly(item, [...fields, 'side'])) {
    return false
  }
  const hasSide = Object.hasOwn(item, 'side')
  return (
    fields.every((name) => isText(item[name])) && (!hasSide || RETIRED_SIDES.includes(item.side))
  )
}

// Each list's items: what one looks like, whether it is one, and the text the list is sorted by.
const LISTS = {
  queryHelpers: { wanted: 'a string', is: isText, key: (item) => item },
  transportFiles: { wanted: 'a string', is: isText, key: (item) => item },
  entryPoints: {
    wanted: '{ file, test }',
    is: record(['file', 'test']),
    key: (item) => `${item.file} ${item.test}`,
  },
  testedBy: {
    wanted: '{ file, kind, test }',
    is: record(['file', 'kind', 'test']),
    key: (item) => `${item.file} ${item.kind} ${item.test}`,
  },
  flows: {
    wanted:
      'a flow: { id, name, specs, process } with a server or a ui list (a server list when process is true), its lists sorted and its id in kebab case',
    is: isFlow,
    key: (item) => item.id,
  },
  retiredFlows: {
    wanted: '{ id, reason, replacedBy }, with a side of server, ui or process when only that went',
    is: isRetiredFlow,
    key: (item) => (item.side === undefined ? item.id : `${item.id} ${item.side}`),
  },
  specsWithoutFlow: {
    wanted: '{ spec, reason }',
    is: record(['spec', 'reason']),
    key: (item) => item.spec,
  },
}

const EMPTY = Object.fromEntries(Object.keys(LISTS).map((name) => [name, []]))

/** One line for each thing wrong with a list: an item of the wrong shape, or out of order. */
function listErrors(name, { wanted, is, key }, items) {
  if (!Array.isArray(items)) {
    return [`${name} is not a list`]
  }
  const errors = []
  let previous = null
  items.forEach((item, index) => {
    if (!is(item)) {
      errors.push(`${name}[${index}] is not ${wanted}`)
      return
    }
    const itemKey = key(item)
    if (previous !== null && itemKey === previous) {
      errors.push(`${name}[${index}] repeats ${itemKey}`)
    } else if (previous !== null && itemKey < previous) {
      errors.push(`${name}[${index}] is not sorted`)
    }
    previous = itemKey
  })
  return errors
}

/** A register's lists, with one `errors` line for each thing wrong with its text. */
function parseRegister(text) {
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return { ...EMPTY, errors: [`not JSON: ${error.message}`] }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ...EMPTY, errors: ['not an object'] }
  }
  const errors = Object.keys(parsed)
    .filter((name) => !Object.hasOwn(LISTS, name))
    .map((name) => `${name} ${UNKNOWN_LIST}`)
  const register = {}
  for (const [name, shape] of Object.entries(LISTS)) {
    const items = Object.hasOwn(parsed, name) ? parsed[name] : []
    const found = listErrors(name, shape, items)
    errors.push(...found)
    // A list with a fault is read as empty, so one bad item cannot hide behind a good one.
    register[name] = found.length === 0 ? items : []
  }
  return { ...register, errors }
}

/** The tree's register. A tree without the file has an empty one. */
function readRegister(root) {
  const path = join(root, REGISTER)
  return existsSync(path) ? parseRegister(readFileSync(path, 'utf8')) : { ...EMPTY, errors: [] }
}

module.exports = { FLOW_SIDES, REGISTER, UNKNOWN_LIST, parseRegister, readRegister }
