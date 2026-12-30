import type { RevisionChangeDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { LOT } from '#test/support/match-results.ts'
import { decideGuidance } from './identity-notices.service.ts'

const output: RevisionChangeDto = {
  kind: 'proposal',
  proposal_id: testId('b', 1),
  proposal_kind: 'research/1',
  state: 'stale',
  reason: 'source_superseded',
}
const question: RevisionChangeDto = {
  kind: 'open_question',
  lot_id: LOT,
  question_id: testId('8', 1),
}
const flag: RevisionChangeDto = { kind: 'open_flag', lot_id: LOT, flag_id: testId('8', 2) }

describe('what a decision asks of a session', () => {
  for (const { name, changes, asks } of [
    { name: 'nothing listed', changes: [], asks: [] },
    { name: 'an output', changes: [output], asks: ['output'] },
    { name: 'a question', changes: [question], asks: ['question'] },
    { name: 'a flag', changes: [flag], asks: ['flag'] },
    { name: 'all three', changes: [flag, question, output], asks: ['output', 'question', 'flag'] },
  ]) {
    test(`${name}: it asks only about what is listed`, () => {
      const said = decideGuidance(changes)
      const parts = {
        output: said.includes('each output listed'),
        question: said.includes('close_question'),
        flag: said.includes('open flag listed'),
      }
      assert.deepEqual(
        Object.entries(parts).flatMap(([part, asked]) => (asked ? [part] : [])),
        asks,
      )
    })
  }
})
