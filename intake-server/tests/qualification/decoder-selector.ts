import { globSync } from 'node:fs'
import { join } from 'node:path'

/** The two checkouts may be on opposite sides of the test move. */
export function findTest(checkout: string, stem: string) {
  const matches = globSync(['src/**/*.test.ts', 'tests/**/*.test.ts'], {
    cwd: join(checkout, 'intake-server'),
  }).filter((file) =>
    [stem + '.test.ts', stem + '.functional.test.ts'].includes(file.split('/').at(-1)!),
  )
  if (matches.length !== 1) {
    throw new Error('Expected one test for ' + stem + ' in ' + checkout)
  }
  return matches[0]!
}

export function caseSelector(name: string) {
  return '^(?:.+ )?' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'
}
