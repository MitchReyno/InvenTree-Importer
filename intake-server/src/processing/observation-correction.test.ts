import { assert, describe, test } from 'vitest'
import {
  correctionTold,
  leavesIdentity,
  type ObservationCorrection,
} from './observation-correction.ts'

const reading: ObservationCorrection['reading'] = {
  before: { markings: ['74HC00'] },
  after: { markings: ['74HCT00'] },
}
const region: ObservationCorrection['region'] = {
  before: { kind: 'lines', from_line: 1, to_line: 2 },
  after: { kind: 'lines', from_line: 1, to_line: 3 },
}
const count = { before: 10, after: 12 }
const sameItem = [{ observationId: 'second', before: null, after: 'first' }]

describe('observation-correction', () => {
  const CASES: [string, ObservationCorrection, boolean][] = [
    ['a count', { count }, true],
    ['a count no longer given', { count: { before: 10, after: null } }, true],
    ['a same-item mark', { sameItem }, true],
    ['a reading', { reading }, false],
    ['a region', { region }, false],
    ['a reading and a count', { reading, count }, false],
    ['a region and a count', { region, count }, false],
  ]
  for (const [what, correction, leaves] of CASES) {
    test(`${what} ${leaves ? 'leaves' : 'does not leave'} the identity`, () => {
      assert.strictEqual(leavesIdentity(correction), leaves)
    })
  }

  test('each session is told what to do again, by who corrected what', () => {
    const told = (bySession: boolean, toLead: boolean, identityStands: boolean) =>
      correctionTold({ bySession, toLead, identityStands })
    assert.deepEqual(told(false, true, true), {
      fields: ['quantity'],
      reason:
        'The operator corrected an observation’s count (or same-item mark), which doesn’t change what its lot is; publish the lot’s facts again.',
    })
    assert.deepEqual(told(false, false, true), {
      fields: ['quantity'],
      reason:
        'The operator corrected an observation’s count (or same-item mark) that this lot’s work relied on; revise what relied on it.',
    })
    assert.deepEqual(told(true, true, true), {
      fields: ['quantity'],
      reason:
        'Examine revised an observation’s count, which doesn’t change what its lot is; publish the lot’s facts again.',
    })
    assert.deepEqual(told(true, false, true), {
      fields: ['quantity'],
      reason:
        'Examine revised an observation’s count that this lot’s work relied on; revise what relied on it.',
    })
    const fields = ['markings', 'identity']
    assert.deepEqual(told(false, true, false), {
      fields,
      reason: 'The operator corrected an observation’s reading; look at its lot again.',
    })
    assert.deepEqual(told(false, false, false), {
      fields,
      reason:
        'The operator corrected a reading this lot relies on, so what relied on it is stale. If the lot’s identity rested on it, the lot is held, and you are told what to decide once it can run again.',
    })
    for (const toLead of [true, false]) {
      assert.deepEqual(told(true, toLead, false), {
        fields,
        reason:
          'Examine revised an observation’s reading, so what relied on its earlier reading is stale. If the lot’s identity rested on it, the lot is held, and you are told what to decide once it can run again.',
      })
    }
  })
})
