import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { isDatasheetAttachment } from '#/inventory/datasheet.ts'

describe('datasheet', () => {
  test('a datasheet is an attachment whose comment starts “Datasheet”, whatever its file or link', () => {
    const row = (
      comment: string | null,
      attachment: string | null = null,
      link: string | null = null,
    ) => ({
      comment,
      attachment,
      link,
    })
    assert.strictEqual(isDatasheetAttachment(row('Datasheet')), true)
    assert.strictEqual(isDatasheetAttachment(row('  datasheet (manufacturer)')), true)
    assert.strictEqual(isDatasheetAttachment(row('Not a datasheet — inspection notes')), false)
    assert.strictEqual(
      isDatasheetAttachment(row('Inspection photo', '/media/datasheet-scan.pdf')),
      false,
    )
    assert.strictEqual(
      isDatasheetAttachment(row(null, null, 'https://example.invalid/datasheet.pdf')),
      false,
    )
  })
})
