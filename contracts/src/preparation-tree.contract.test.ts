import { assert, describe, test } from 'vitest'
import { conforms } from './index.ts'
import { PREPARATION_NODE_KINDS } from './preparation-tree.ts'
import { TEST_IDS } from './testing/ids.ts'

const NODE = {
  key: 'part:1',
  kind: 'part',
  label: 'LM358N',
  detail: null,
  state: 'new',
  parent_key: null,
  location_key: null,
  lot_id: null,
  part_subject_id: null,
}
const node = (change: object = {}) => conforms('PreparationNode', { ...NODE, ...change })

describe('preparation-tree', () => {
  test('a node is one of the records a preparation writes, in one of its states', () => {
    for (const kind of PREPARATION_NODE_KINDS) {
      assert.isTrue(node({ kind }), kind)
    }
    assert.isFalse(node({ kind: 'batch' }))
    assert.isTrue(node({ state: 'not_ticked' }))
    assert.isFalse(node({ state: 'deleted' }))
  })

  test('an update lists each field it changes, from nothing or to nothing', () => {
    const change = { field: 'description', before: null, after: 'Dual op-amp' }

    assert.isTrue(node({ changes: [change, { ...change, before: 'Op-amp', after: null }] }))
    assert.isFalse(node({ changes: [{ field: 'description', after: 'Dual op-amp' }] }))
    assert.isFalse(node({ changes: [{ ...change, before: '' }] }))
    assert.isTrue(node({ changes: Array.from({ length: 50 }, () => change) }))
    assert.isFalse(node({ changes: Array.from({ length: 51 }, () => change) }))
  })

  test('a tree has its nodes, or none for a plan it cannot place', () => {
    const tree = (nodes: unknown) =>
      conforms('PreparationTree', {
        preparation_id: TEST_IDS.job,
        plan_version: 'bench-intake-plan/5',
        nodes,
        complete: false,
      })

    assert.isTrue(tree([NODE]))
    assert.isTrue(tree(null))
    assert.isFalse(tree([{ ...NODE, parent_key: undefined }]))
    assert.isFalse(tree([{ ...NODE, extra: 1 }]))
    assert.isFalse(tree(undefined))
  })
})
