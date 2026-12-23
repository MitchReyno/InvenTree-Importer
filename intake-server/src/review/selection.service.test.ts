import { assert, describe, test } from 'vitest'
import type { ManualConfig } from './authority.service.ts'
import type { ManualMaterial } from './model.ts'
import { commandScope, normalizedScope, warningIssues } from './selection.service.ts'

// TODO(#1169): checkedSelection's capability refusals are covered only by the PostgreSQL tests.
describe('selection.service', () => {
  test('a command key belongs to one operator, action, target context and resource', () => {
    const config = { actorId: 'actor', targetId: 't', targetContextId: 'c' } as ManualConfig

    assert.deepEqual(commandScope(config, 'manual_review', 'batch', 'key'), {
      actorId: 'actor',
      action: 'manual_review',
      resourceKey: 't:c:batch',
      key: 'key',
    })
  })

  test('the same lots in another order are the same payload, and the request is kept', () => {
    const input = { expected_batch_revision: '4', selected_lot_ids: ['b', 'a'] }

    assert.deepEqual(normalizedScope(input), {
      expected_batch_revision: '4',
      selected_lot_ids: ['a', 'b'],
    })
    assert.deepEqual(input.selected_lot_ids, ['b', 'a'])
  })

  test('a warning blocks until it is dismissed', () => {
    const warning = { code: 'no_supporting_evidence', message: 'No note.', lotId: 'lot' }
    const material = {
      warnings: [
        { ...warning, disposition: null },
        { ...warning, lotId: 'dismissed', disposition: { reason: 'Known' } },
      ],
    } as unknown as ManualMaterial

    assert.deepEqual(warningIssues(material), [
      { code: 'warning_unresolved', message: 'No note.', lot_id: 'lot', run_id: null },
    ])
  })
})
