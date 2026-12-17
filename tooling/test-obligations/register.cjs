'use strict'

// The register: what the checker cannot read from the code. Entry points with the test that
// starts each, `tested-by` links, the query helpers the SQL trigger lists, and the hand-written
// transport files. Kept by hand. See TESTING.md, "What a change ships".

const { existsSync, readFileSync } = require('node:fs')
const { join } = require('node:path')

const REGISTER = 'tooling/test-obligations/register.json'

const EMPTY = { queryHelpers: [], transportFiles: [], entryPoints: [], testedBy: [] }

// Each list's item: the fields an object must hold as strings, or null for a plain string.
const LISTS = {
  queryHelpers: null,
  transportFiles: null,
  entryPoints: ['file', 'test'],
  testedBy: ['file', 'kind', 'test'],
}

const keyOf = (fields, item) =>
  fields === null ? item : fields.map((name) => item[name]).join(' ')

function hasShape(fields, item) {
  if (fields === null) {
    return typeof item === 'string' && item !== ''
  }
  const isObject = typeof item === 'object' && item !== null && !Array.isArray(item)
  return (
    isObject &&
    Object.keys(item).length === fields.length &&
    fields.every((name) => typeof item[name] === 'string' && item[name] !== '')
  )
}

/** One line for each thing wrong with a list: an item of the wrong shape, or out of order. */
function listErrors(name, fields, items) {
  if (!Array.isArray(items)) {
    return [`${name} is not a list`]
  }
  const errors = []
  const wanted = fields === null ? 'a string' : `{ ${fields.join(', ')} }`
  let previous = null
  items.forEach((item, index) => {
    if (!hasShape(fields, item)) {
      errors.push(`${name}[${index}] is not ${wanted}`)
      return
    }
    const key = keyOf(fields, item)
    if (previous !== null && key === previous) {
      errors.push(`${name}[${index}] repeats ${key}`)
    } else if (previous !== null && key < previous) {
      errors.push(`${name}[${index}] is not sorted`)
    }
    previous = key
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
    .map((name) => `${name} is not a list the checker knows`)
  const register = {}
  for (const [name, fields] of Object.entries(LISTS)) {
    const items = parsed[name] ?? []
    const found = listErrors(name, fields, items)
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

module.exports = { REGISTER, parseRegister, readRegister }
