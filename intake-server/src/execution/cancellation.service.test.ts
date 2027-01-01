import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { fakeExecutor, RUN } from '#test/support/fake-executor.ts'
import { cancelRun } from './authority.service.ts'
import { cancellationVersion, selectionRevoked } from './cancellation.service.ts'
import { selectSupportedRecovery } from './effects/effects-recovery.service.ts'

const LINE = testId('c', 1)
const cancel = ({ client }: ReturnType<typeof fakeExecutor>) =>
  cancelRun(client, RUN.runId, RUN.actorId)

describe('cancellation.service', () => {
  test('a run is at version 0 until it is cancelled', async () => {
    const db = fakeExecutor()

    assert.strictEqual(await cancellationVersion(db.client, RUN.runId), '0')
    await cancel(db)
    assert.strictEqual(await cancellationVersion(db.client, RUN.runId), '1')
  })

  test('a start is revoked by any cancellation, a recovery only by a later one', async () => {
    const db = fakeExecutor()
    const revoked = (...ids: string[]) => selectionRevoked(db.client, RUN.runId, ids)
    const recover = () =>
      selectSupportedRecovery(db.client, RUN.runId, LINE, RUN.actorId, 'resume_effect')

    assert.isFalse(await revoked())
    const early = await recover()
    assert.isFalse(await revoked(early))
    await cancel(db)
    const late = await recover()

    assert.isTrue(await revoked())
    assert.isTrue(await revoked(early))
    assert.isFalse(await revoked(late))
    assert.isTrue(await revoked(early, late))
  })

  test('a selection the run does not hold is a fault, not a cancellation', async () => {
    const { client } = fakeExecutor()

    await expect(selectionRevoked(client, RUN.runId, [testId('9', 9)])).rejects.toThrow(
      'manual_dispatch_binding_mismatch',
    )
  })
})
