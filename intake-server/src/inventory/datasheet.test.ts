import { assert, test, describe } from 'vitest'
import { datasheetFinding, isDatasheetAttachment } from '#/inventory/datasheet.ts'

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

  test('any page can show a datasheet, and only a whole list shows none', () => {
    const scope = { model: 'manufacturerpart', id: '88' }
    const file = (pk: string, comment: string) => ({
      pk,
      comment,
      attachment: null,
      link: null,
      model_type: 'manufacturerpart',
      model_id: '88',
    })
    const page = (count: number, ...rows: ReturnType<typeof file>[]) => ({ count, rows })
    const found = (given: ReturnType<typeof page>, own?: string[]) =>
      datasheetFinding(given, scope, own)
    assert.strictEqual(found(page(0)), 'absent')
    assert.strictEqual(found(page(1, file('1', 'Drawing'))), 'absent')
    assert.strictEqual(found(page(200, file('1', 'Datasheet'))), 'present')
    assert.strictEqual(found(page(2, file('1', 'Drawing'))), 'unknown')
    // One this run made doesn't count, but another beside it does.
    assert.strictEqual(found(page(1, file('1', 'Datasheet')), ['1']), 'absent')
    const both = page(2, file('1', 'Datasheet'), file('2', 'datasheet (maker)'))
    assert.strictEqual(found(both, ['1']), 'present')
  })
})
