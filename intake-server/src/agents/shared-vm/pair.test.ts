import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { describe, expect, test } from 'vitest'
import { pairing } from './pair.ts'

async function directory(t: TestHooks, ...names: string[]) {
  const path = await mkdtemp(join(tmpdir(), 'pair-'))
  testCleanup(t).after(() => rm(path, { recursive: true, force: true }))
  for (const name of names) {
    await writeFile(join(path, name), 'not a certificate')
  }
  return path
}

describe('pair', () => {
  test('files that are not certificates and a key are refused', async (t) => {
    const path = await directory(t, 'ca.pem', 'cert.pem', 'key.pem')

    await expect(pairing(path)).rejects.toThrow('invalid_pairing')
  })

  test('a pairing with a file missing names the file', async (t) => {
    const path = await directory(t, 'ca.pem', 'cert.pem')

    await expect(pairing(path)).rejects.toMatchObject({
      code: 'ENOENT',
      path: join(path, 'key.pem'),
    })
  })
})
