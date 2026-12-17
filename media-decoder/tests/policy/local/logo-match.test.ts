import { assert } from '@invimport/test-kit/assert'
import { test } from 'vitest'
import { readdir, readFile } from 'node:fs/promises'
import { LOGO_SET_DIRECTORY } from '../../../src/logo-match.ts'

const SKILL_DATA = new URL(
  '../../../../.claude/skills/chip-logo-identification/data/',
  import.meta.url,
)

test('the bundled logo set is the skill reference set, byte for byte', async () => {
  const bundledIndex = await readFile(new URL('index.json', LOGO_SET_DIRECTORY))
  assert.ok(bundledIndex.equals(await readFile(new URL('index.json', SKILL_DATA))))
  const index = JSON.parse(bundledIndex.toString('utf8')) as { file: string }[]
  const bundledLogos = await readdir(new URL('logos/', LOGO_SET_DIRECTORY))
  assert.strictEqual(bundledLogos.length, index.length)
  for (const entry of index) {
    const bundled = await readFile(new URL(entry.file, LOGO_SET_DIRECTORY))
    assert.ok(bundled.equals(await readFile(new URL(entry.file, SKILL_DATA))), entry.file)
  }
})
