import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testId } from '@invimport/contracts/testing'
import { afterEach, assert, beforeEach, describe, expect, test } from 'vitest'
import { bindMediaStore } from './store-binding.ts'

const STORE = testId('a', 1)

describe('store-binding', () => {
  let root: string
  let marker: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'store-binding-'))
    marker = join(root, '.media-store.json')
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  test('an empty directory is bound once, privately, and recognised again', async () => {
    await bindMediaStore(root, STORE)
    writeFileSync(join(root, 'blob'), '')
    await bindMediaStore(root, STORE)

    assert.strictEqual(
      readFileSync(marker, 'utf8'),
      `{"version":"media-store/1","store_id":"${STORE}"}\n`,
    )
    assert.strictEqual(statSync(marker).mode & 0o777, 0o600)
  })

  test("another store's directory is refused and left as it was", async () => {
    await bindMediaStore(root, STORE)
    const before = readFileSync(marker, 'utf8')

    await expect(bindMediaStore(root, testId('a', 2))).rejects.toThrow(
      'media_store_identity_mismatch',
    )
    assert.strictEqual(readFileSync(marker, 'utf8'), before)
  })

  test('a directory holding files but no marker is never adopted', async () => {
    writeFileSync(join(root, 'blob'), '')

    await expect(bindMediaStore(root, STORE)).rejects.toThrow('unbound_nonempty_media_store')
  })

  test('a marker others could write, one cut short or a link to one is refused', async () => {
    await bindMediaStore(root, STORE)
    chmodSync(marker, 0o644)
    await expect(bindMediaStore(root, STORE)).rejects.toThrow('unsafe_media_store_marker')
    chmodSync(marker, 0o600)
    const whole = readFileSync(marker)
    writeFileSync(marker, whole.subarray(1))
    await expect(bindMediaStore(root, STORE)).rejects.toThrow('unsafe_media_store_marker')
    writeFileSync(marker, whole)
    renameSync(marker, join(root, 'real'))
    symlinkSync(join(root, 'real'), marker)
    await expect(bindMediaStore(root, STORE)).rejects.toMatchObject({ code: 'ELOOP' })
  })

  test('a store ID that is not one is refused before anything is written', async () => {
    for (const id of ['', 'x', `${STORE}\n`, STORE.toUpperCase()]) {
      await expect(bindMediaStore(root, id)).rejects.toThrow('invalid_media_store_identity')
    }
    await bindMediaStore(root, STORE)
  })
})
