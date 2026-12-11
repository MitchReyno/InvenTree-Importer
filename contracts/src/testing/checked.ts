import type { TSchema } from '@sinclair/typebox'
import type { ValidateFunction } from 'ajv/dist/2020.js'
import { contractAjv, schemas, validationIssues } from '../index.ts'
import { copyValidationIssues } from '../validation-issues.ts'

export type ContractName = keyof typeof schemas

/** The value, once its contract accepts it; otherwise an error listing each refused field. */
export function checked<T>(name: ContractName, value: T): T {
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
 * `checked` for a shape that is part of a contract but not a named one, validated as the named
 * contracts are (string lengths count code points, as the server's do).
 */
/**
 * Refuses an overrides or options argument that is not a plain object, so `null`, an array or a
 * primitive is named rather than spread as no overrides.
 */
export function checkedArgument<T>(label: string, value: T): T {
  const prototype =
    value === null || typeof value !== 'object' ? undefined : Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error(`${label} refuses the built value: / is not an object`)
  }
  return value
}

export function checkedPart<T>(label: string, schema: TSchema, value: T): T {
  // AJV reads a `Date` or other class instance as an object; an argument must be plain.
  if (schema.type === 'object') {
    checkedArgument(label, value)
  }
  let validate = partValidators.get(schema)
  if (!validate) {
    validate = partAjv.compile(schema)
    partValidators.set(schema, validate)
  }
  if (!validate(value)) {
    const fields = copyValidationIssues(schema, validate.errors ?? [])
      .map((issue) => issue.path || '/')
      .join(', ')
    throw new Error(`${label} refuses the built value: ${fields}`)
  }
  return value
}
