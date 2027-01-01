import { assert, describe, test } from 'vitest'
import { tagsRecovery, type TagsFacts, type TagsState } from './tags-recovery.ts'

const facts = (fields: Partial<TagsFacts> = {}): TagsFacts => ({
  latestSend: 7,
  receipt: { sequence: 8, outcome: 'missing_or_changed' },
  dependencies: ['stock', 'link'],
  ...fields,
})

const tags = (fields: Partial<TagsState> = {}): TagsState => ({
  operationKey: 'tags',
  kind: 'stock_tags',
  certainty: 'unknown',
  remotePks: ['5'],
  conflict: null,
  tagsFacts: facts(),
  verification: null,
  recordDeleted: false,
  ...fields,
})

const stock = tags({ operationKey: 'stock', kind: 'create_stock', certainty: 'confirmed' })
const link = tags({ operationKey: 'link', kind: 'link_stock_barcode', certainty: 'confirmed' })

const recovery = (fields: Partial<TagsState> = {}, others: TagsState[] = [stock, link]) =>
  tagsRecovery(tags(fields), [...others, tags(fields)])

describe('tags-recovery', () => {
  test('a read-back newer than the latest update that found no tags offers a resend', () => {
    assert.strictEqual(recovery(), 'resend_tags')
    // A crash can leave a read-back whose update was never recorded as sent.
    assert.strictEqual(recovery({ tagsFacts: facts({ latestSend: null }) }), 'resend_tags')
  })

  test('without that proof the operator can only check again', () => {
    const cases: Partial<TagsFacts>[] = [
      { receipt: null },
      { receipt: { sequence: 6, outcome: 'missing_or_changed' } },
      { receipt: { sequence: 8, outcome: 'unavailable' } },
      { receipt: { sequence: 8, outcome: 'matches' } },
    ]
    for (const fields of cases) {
      assert.strictEqual(recovery({ tagsFacts: facts(fields) }), 'verify_effect')
    }
  })

  test('tags are not resent on a line that is no longer attributed, or beside another unknown', () => {
    const lost = { ...link, certainty: 'unknown' as const }
    const settled = {
      ...link,
      certainty: 'none' as const,
      conflict: 'link_not_attributed' as const,
    }
    assert.strictEqual(recovery({}, [stock, lost]), 'verify_effect')
    assert.strictEqual(recovery({}, [stock, settled]), 'verify_effect')
    assert.strictEqual(recovery({}, [stock]), 'verify_effect')
    const elsewhere = { ...stock, operationKey: 'other', certainty: 'unknown' as const }
    assert.strictEqual(recovery({}, [stock, link, elsewhere]), 'verify_effect')
  })

  test('a step that is settled, confirmed, never sent or of another kind offers nothing', () => {
    const cases: Partial<TagsState>[] = [
      { kind: 'link_stock_barcode' },
      { certainty: 'confirmed' },
      { certainty: 'none', remotePks: [] },
      { remotePks: [] },
      { conflict: 'tags_conflict' },
      { tagsFacts: null },
    ]
    for (const fields of cases) {
      assert.strictEqual(recovery(fields), null)
    }
  })
})
