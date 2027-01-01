import { validate } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { draftBindings, DRAFTS } from '#test/support/catalogue-plan.ts'
import { supplierBinding } from '#test/support/new-supplier.ts'
import { madePartIssue, madeRecordIssue } from './made-record-issues.ts'

const LOT = testId('4', 1)
const CASES = [
  [true, 'target_choice_changed'],
  [false, 'inventory_read_unavailable'],
] as const

describe('made-record-issues', () => {
  test('a drafted record is named with its draft and its lot', () => {
    const record = draftBindings().get(DRAFTS.eprom.draftId)!
    for (const [found, code] of CASES) {
      const issue = madeRecordIssue(record, LOT, found)
      validate('ManualIssue', issue)
      assert.deepEqual([issue.code, issue.lot_id], [code, LOT])
      assert.strictEqual(issue.catalogue!.draft_id, DRAFTS.eprom.draftId)
      assert.include(issue.message, '“EPROM”')
    }
  })

  test('a new supplier is named with its lot, and links to no catalogue draft', () => {
    for (const [found, code] of CASES) {
      const issue = madeRecordIssue(supplierBinding(), LOT, found)
      validate('ManualIssue', issue)
      assert.deepEqual([issue.code, issue.lot_id, issue.catalogue], [code, LOT, undefined])
      assert.include(issue.message, 'the new supplier “Rockby”')
    }
  })

  test('a new Part is named with its lot, however long its name', () => {
    for (const [found, code] of CASES) {
      const issue = madePartIssue('R'.repeat(100), LOT, found)
      validate('ManualIssue', issue)
      assert.deepEqual([issue.code, issue.lot_id], [code, LOT])
      assert.include(issue.message, 'RRR…”')
    }
    assert.include(madePartIssue('BC547', LOT, true).message, 'Put it back there')
  })
})
