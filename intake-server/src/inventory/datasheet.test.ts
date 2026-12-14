import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isDatasheetAttachment } from '#/inventory/datasheet.ts'
import { describe } from 'node:test'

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
    assert.equal(isDatasheetAttachment(row('Datasheet')), true)
    assert.equal(isDatasheetAttachment(row('  datasheet (manufacturer)')), true)
    assert.equal(isDatasheetAttachment(row('Not a datasheet — inspection notes')), false)
    assert.equal(isDatasheetAttachment(row('Inspection photo', '/media/datasheet-scan.pdf')), false)
    assert.equal(
      isDatasheetAttachment(row(null, null, 'https://example.invalid/datasheet.pdf')),
      false,
    )
  })
})
