import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { expect, test } from 'vitest'

const SRC = join(__dirname, '..')

/** The modules that may read what the batch shows of a region: the hook, and what only compares. */
const ALLOWED = ['operator/region-ask.ts', 'operator/useShownRegions.ts']

function readsShown(source: string) {
  return /\bshownRegion\b/.test(source)
}

test('a command takes what it says was shown only from useShownRegions, which also says it', () => {
  const readers = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    .filter((file) => readsShown(readFileSync(join(SRC, file), 'utf8')))
    .map((file) => relative(SRC, join(SRC, file)))
  expect(readers.sort()).toEqual(ALLOWED)
})

test('the check finds the reader however it is imported', () => {
  expect(readsShown("import { shownRegion } from '@invimport/contracts'")).toBe(true)
  expect(readsShown('contracts.shownRegion(observations, id)')).toBe(true)
  expect(readsShown('sameShownRegion(one, other)')).toBe(false)
})
