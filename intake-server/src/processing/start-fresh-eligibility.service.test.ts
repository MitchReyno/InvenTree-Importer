import type { CaptureSnapshotDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { replaceableSession, subjectRetired } from './start-fresh-eligibility.service.ts'

describe('start-fresh-eligibility.service', () => {
  test('a session that ended or cannot go on may be replaced', () => {
    for (const session of [
      'cancelled',
      'failed',
      'interrupted',
      'resume_unavailable',
      'waiting_for_login',
    ]) {
      assert.isTrue(replaceableSession(false, null, session), session)
    }
    for (const session of ['running', 'waiting_for_input', 'complete', null]) {
      assert.isFalse(replaceableSession(false, null, session), String(session))
    }
  })

  test("a grouped lot goes by its own membership, whatever its group's session does", () => {
    for (const membership of ['active', 'cancelled', 'failed']) {
      assert.isTrue(replaceableSession(true, membership, 'running'), membership)
    }
    for (const membership of ['complete', 'moved', null]) {
      assert.isFalse(replaceableSession(true, membership, 'failed'), String(membership))
    }
  })

  test('only a lot can be retired; a batch job has none', () => {
    const snapshot = {
      lots: [{ id: 'live' }, { id: 'retired', retired: true }],
    } as unknown as CaptureSnapshotDto

    assert.isTrue(subjectRetired(snapshot, 'retired'))
    assert.isFalse(subjectRetired(snapshot, 'live'))
    assert.isFalse(subjectRetired(snapshot, null))
  })
})
