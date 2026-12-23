import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, assert, beforeEach, describe, expect, test } from 'vitest'
import { newDirectory, privateDirectory, privateFile, writeExclusive } from './files.ts'

describe('files', () => {
  let root: string

  beforeEach(() => {
    // The real path, since macOS puts its temporary directory behind a link.
    root = realpathSync(mkdtempSync(join(tmpdir(), 'operations-files-')))
  })

  afterEach(() => rmSync(root, { recursive: true, force: true }))

  test('a private file is read whole, up to exactly its limit', async () => {
    const path = join(root, 'file')
    writeFileSync(path, 'abcde', { mode: 0o600 })

    assert.strictEqual((await privateFile(path, 5)).toString(), 'abcde')
    await expect(privateFile(path, 4)).rejects.toThrow('private_operational_file_required')
  })

  test('a shared file, a directory, a link and a missing file are refused', async () => {
    const path = join(root, 'file')
    writeFileSync(path, 'x', { mode: 0o600 })
    symlinkSync(path, join(root, 'link'))

    await expect(privateFile(join(root, 'link'), 10)).rejects.toMatchObject({ code: 'ELOOP' })
    await expect(privateFile(join(root, 'none'), 10)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(privateFile(root, 1_000_000)).rejects.toThrow('private_operational_file_required')
    for (const mode of [0o640, 0o604]) {
      chmodSync(path, mode)
      await expect(privateFile(path, 10)).rejects.toThrow('private_operational_file_required')
    }
  })

  test('a directory must be private and reached without a link', async () => {
    const directory = join(root, 'private')
    mkdirSync(join(directory, 'inner'), { recursive: true, mode: 0o700 })
    symlinkSync(directory, join(root, 'link'))
    writeFileSync(join(root, 'file'), '', { mode: 0o600 })

    assert.strictEqual(await privateDirectory(`${directory}/`), directory)
    for (const path of [join(root, 'link'), join(root, 'link', 'inner'), join(root, 'file')]) {
      await expect(privateDirectory(path), path).rejects.toThrow(
        'private_operational_directory_required',
      )
    }
    chmodSync(directory, 0o750)
    await expect(privateDirectory(directory)).rejects.toThrow(
      'private_operational_directory_required',
    )
  })

  test('a new directory is private, and never takes over one that exists', async () => {
    const path = join(root, 'new')

    assert.strictEqual(await newDirectory(path), path)
    assert.strictEqual(statSync(path).mode & 0o777, 0o700)
    await expect(newDirectory(path)).rejects.toMatchObject({ code: 'EEXIST' })
    symlinkSync(path, join(root, 'link'))
    await expect(newDirectory(join(root, 'link', 'inner'))).rejects.toThrow(
      'symlink_operational_parent',
    )
  })

  test('an exclusive write is private and never replaces a file', async () => {
    const path = join(root, 'manifest')
    await writeExclusive(path, 'first')

    assert.strictEqual(statSync(path).mode & 0o777, 0o600)
    await expect(writeExclusive(path, 'second')).rejects.toMatchObject({ code: 'EEXIST' })
    assert.strictEqual(readFileSync(path, 'utf8'), 'first')
  })
})
