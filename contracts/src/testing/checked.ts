import type { TSchema } from '@sinclair/typebox'
import type { ValidateFunction } from 'ajv/dist/2020.js'
import { contractAjv, schemas, validationIssues } from '../index.ts'
import { copyValidationIssues } from '../validation-issues.ts'

export type ContractName = keyof typeof schemas

/** The value, once its contract accepts it; otherwise an error listing each refused field. */
export function checked<T>(name: ContractName, value: T): T {
  const nonJson = nonJsonPath(value)
  if (nonJson !== undefined) {
    throw new Error(`${name} refuses the built value: ${nonJson} is not JSON data`)
  }
  const issues = validationIssues(name, value)
  if (issues.length > 0) {
    const fields = issues.map((issue) => `${issue.path || '/'} (${issue.rule})`).join(', ')
    throw new Error(`${name} refuses the built value: ${fields}`)
  }
  return value
}

const partAjv = contractAjv()
const partValidators = new WeakMap<TSchema, ValidateFunction>()

/**
 * The path of the first value under `value` that is not JSON data, such as a `Map`, a `Date` or an
 * explicit `undefined`, which JSON drops from an object and turns to null in an array.
 */
function nonJsonPath(
  value: unknown,
  path = '',
  ancestors: readonly object[] = [],
): string | undefined {
  if (value === null || typeof value !== 'object') {
    return undefined
  }
  const prototype = Object.getPrototypeOf(value)
  const plain = Array.isArray(value)
    ? prototype === Array.prototype
    : prototype === Object.prototype || prototype === null
  // A cycle cannot be sent as JSON; a value shared by two fields can.
  if (!plain || ancestors.includes(value)) {
    return path || '/'
  }
  for (const [key, item] of Object.entries(value)) {
    if (!['object', 'string', 'number', 'boolean'].includes(typeof item)) {
      return `${path}/${key}`
    }
    const found = nonJsonPath(item, `${path}/${key}`, [...ancestors, value])
    if (found !== undefined) {
      return found
    }
  }
  return undefined
}

/**
 * Refuses an overrides or options argument that is not a plain object, so `null`, an array or a
 * primitive is named rather than spread as no overrides, and one with an explicit `undefined`,
 * which would read as absent and pick a default.
 */
export function checkedArgument<T>(label: string, value: T): T {
  const prototype =
    value === null || typeof value !== 'object' ? undefined : Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error(`${label} refuses the built value: / is not an object`)
  }
  const unset = Object.entries(value as object).find(([, item]) => item === undefined)
  if (unset) {
    throw new Error(`${label} refuses the built value: /${unset[0]} is not JSON data`)
  }
  return value
}

/**
 * `checked` for a shape that is part of a contract but not a named one, validated as the named
 * contracts are (string lengths count code points, as the server's do).
 */
export function checkedPart<T>(label: string, schema: TSchema, value: T): T {
  // AJV reads a `Map`, `Date` or other class instance as an object, at any depth.
  if (schema.type === 'object') {
    checkedArgument(label, value)
  }
  const nonJson = nonJsonPath(value)
  if (nonJson !== undefined) {
    throw new Error(`${label} refuses the built value: ${nonJson} is not JSON data`)
  }
  let validate = partValidators.get(schema)
  if (!validate) {
    validate = partAjv.compile(schema)
    partValidators.set(schema, validate)
  }
  if (!validate(value)) {
    const fields = copyValidationIssues(schema, validate.errors ?? [], value)
      .map((issue) => issue.path || '/')
      .join(', ')
    throw new Error(`${label} refuses the built value: ${fields}`)
  }
  return value
}
