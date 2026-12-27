import { assert, describe, test } from 'vitest'
import { fileState, type FileAttempt, type FileCheck } from './file-state.ts'

const attempt = (
  sequence: number,
  kind: FileAttempt['kind'],
  status: number | null,
  outcome: FileAttempt['outcome'] = status === null ? 'transport_loss' : 'response',
): FileAttempt => ({ sequence: BigInt(sequence), kind, outcome, status })
const check = (sequence: number, outcome: FileCheck['outcome']): FileCheck => ({
  sequence: BigInt(sequence),
  outcome,
})
const upload = attempt(2, 'upload', 201)

describe('file-state', () => {
  for (const [name, attempts, checks, reason, maybeSent] of [
    ['nothing asked', [], [], 'not_sent', false],
    [
      'an upload proven not sent',
      [attempt(1, 'upload', null, 'proven_not_sent')],
      [],
      'not_sent',
      false,
    ],
    ['an upload with no outcome kept', [attempt(1, 'upload', null, null)], [], 'not_known', true],
    ['a lost upload', [attempt(1, 'upload', null)], [], 'not_known', true],
    ['a refused upload', [attempt(1, 'upload', 400)], [], 'refused', true],
    ['a read the user may not make', [attempt(1, 'read', 403)], [], 'not_allowed', false],
    ['an upload the user may not make', [attempt(1, 'upload', 401)], [], 'not_allowed', true],
    ['a file found changed', [upload], [check(3, 'changed')], 'changed', true],
    [
      'a file sent again since it changed',
      [attempt(4, 'upload', null)],
      [check(3, 'changed')],
      'not_known',
      true,
    ],
  ] as const) {
    test(`${name}`, () => {
      assert.deepEqual(fileState(attempts, checks), { reason, maybeSent, over: false })
    })
  }

  test('an attached file stays so, whatever is asked after', () => {
    const later = [upload, attempt(5, 'read', 403)]

    assert.deepEqual(fileState(later, [check(3, 'changed'), check(4, 'attached')]), {
      reason: null,
      maybeSent: true,
      over: true,
    })
  })

  test('a deleted record’s file is over without being attached', () => {
    assert.deepEqual(fileState([attempt(1, 'read', 404)], [check(1, 'record_deleted')]), {
      reason: 'record_deleted',
      maybeSent: false,
      over: true,
    })
  })
})
