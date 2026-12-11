import type { TSchema } from '@sinclair/typebox'
import { Value } from '@sinclair/typebox/value'
import { schemas, validationIssues } from '../index.ts'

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

/** `checked` for a shape that is part of a contract but not a named one. */
export function checkedPart<T>(label: string, schema: TSchema, value: T): T {
  if (!Value.Check(schema, value)) {
    const fields = [
      ...new Set([...Value.Errors(schema, value)].map((error) => error.path || '/')),
    ].join(', ')
    throw new Error(`${label} refuses the built value: ${fields}`)
  }
  return value
}
