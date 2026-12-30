import { assert, describe, expect, test } from 'vitest'
import { INVENTREE_UPLOAD_LIMIT_BYTES } from '@invimport/contracts/media'
import { sha256 } from '#/digest.ts'
import { evidenceFile } from '#test/support/evidence-archives.ts'
import {
  archiveBytes,
  archiveName,
  buildArchive,
  decodeEvidenceArchive,
  encodeEvidenceArchive,
  evidenceArchive,
  type EvidenceArchive,
} from './evidence-archive.ts'

const MIB = 1024 * 1024
const names = (files: EvidenceArchive['files']) => files.map(({ name }) => name)

describe('evidence-archive', () => {
  test('lists each original once, under a name of its own that any computer can hold', () => {
    const photo = evidenceFile(1, 'bag.JPG', 10)
    const [original] = photo.versions
    photo.versions.push({ ...original!, id: 'crop', kind: 'derived' })
    const { files, left_out: leftOut } = evidenceArchive([
      photo,
      evidenceFile(2, 'bag.JPG', 10),
      evidenceFile(3, '../a\\b: "c"?\u202e\n', 10, 'application/pdf'),
      evidenceFile(4, 'Rev 1.2', 10, 'application/pdf'),
      evidenceFile(5, 'raw.heic', 10, 'application/octet-stream'),
      evidenceFile(6, `${'long '.repeat(60)}.png`, 10, 'image/png'),
    ])!

    assert.isEmpty(leftOut)
    assert.deepInclude(files[0], { version_id: original!.id, sha256: original!.digest })
    assert.deepEqual(names(files).slice(0, 5), [
      '001 bag.JPG',
      '002 bag.JPG',
      '003 .._a_b_ _c__.pdf',
      '004 Rev 1.2.pdf',
      '005 raw.heic',
    ])
    assert.match(names(files)[5]!, /^006 long .+….png$/)
    assert.isBelow(names(files)[5]!.length, 100)
  })

  test('a batch with no photos or documents has no archive', () => {
    assert.isNull(evidenceArchive([]))
  })

  test('the largest files are left out until it fits, and the zip names each one', async () => {
    const list = evidenceArchive([
      evidenceFile(1, 'a.jpg', 3 * MIB),
      evidenceFile(2, 'invoice.pdf', 6 * MIB, 'application/pdf'),
      evidenceFile(3, 'b.jpg', 5 * MIB),
    ])!

    assert.deepEqual(names(list.files), ['001 a.jpg', '003 b.jpg'])
    assert.deepEqual(names(list.left_out), ['002 invoice.pdf'])
    const zip = await buildArchive(list, async (digest) =>
      Buffer.alloc(digest === list.files[0]!.sha256 ? 3 * MIB : 5 * MIB),
    )
    assert.strictEqual(zip.length, archiveBytes(list))
    assert.isAtMost(zip.length, INVENTREE_UPLOAD_LIMIT_BYTES)
    assert.include(
      zip.subarray(-1000).toString('utf8'),
      `002 invoice.pdf\n  ${6 * MIB} bytes, SHA-256 ${list.left_out[0]!.sha256}`,
    )
  })

  test('a file fits exactly up to the limit, and one that never fits leaves only the note', () => {
    const file = [evidenceFile(1, 'a.jpg', 100)]
    const size = archiveBytes(evidenceArchive(file)!)

    assert.isEmpty(evidenceArchive(file, size)!.left_out)
    const none = evidenceArchive(file, size - 1)!
    assert.isEmpty(none.files)
    assert.deepEqual(names(none.left_out), ['001 a.jpg'])
  })

  test('the largest batch’s list fits where it is kept', () => {
    const evidence = Array.from({ length: 200 }, (_, index) =>
      evidenceFile(index + 1, '\u{1F4F7}'.repeat(256), 20 * MIB),
    )

    const { bytes, digest } = encodeEvidenceArchive(evidenceArchive(evidence)!)

    assert.lengthOf(decodeEvidenceArchive(bytes, digest.toString('hex')).left_out, 200)
  })

  test('one list always gives one zip, named by its bytes', async () => {
    const contents = [Buffer.from('one'), Buffer.alloc(1000, 'two')]
    const list = evidenceArchive(
      [evidenceFile(1, 'one.jpg', contents[0]!), evidenceFile(2, 'two', contents[1]!)],
      600,
    )!
    const read = async (digest: string) =>
      contents.find((bytes) => sha256(bytes).toString('hex') === digest)!

    const zip = await buildArchive(list, read)

    assert.lengthOf(list.files, 1)
    assert.strictEqual(archiveName(sha256(zip)), 'evidence-bf6497214cb8.zip')
  })

  test('a list that isn’t the one named, or is of another version, is refused', () => {
    const list = evidenceArchive([evidenceFile(1, 'a.jpg', 1)])!
    const { bytes, digest } = encodeEvidenceArchive(list)
    const later = encodeEvidenceArchive({ ...list, version: 'bench-evidence-archive/2' as never })

    assert.deepEqual(decodeEvidenceArchive(bytes, digest.toString('hex')), list)
    expect(() => decodeEvidenceArchive(bytes, 'a'.repeat(64))).toThrow()
    expect(() => decodeEvidenceArchive(later.bytes, later.digest.toString('hex'))).toThrow()
  })
})
