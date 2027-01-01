import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { effectsRun } from '#test/support/effects-run.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import {
  fakeExecutor,
  journalCreate,
  journalUpload,
  MEDIA_PLAN,
  RUN,
  STOCK_PLAN,
} from '#test/support/fake-executor.ts'
import { selectAttachmentRecovery } from './attachments/attachment-recovery.service.ts'
import { selectRecovery } from './authority.service.ts'
import { verificationOnlySelection } from './verification-selection.service.ts'

useSystemClock()

describe('verification-selection.service', () => {
  test('a selection only checks when all of it does', async () => {
    const { client, tables } = fakeExecutor({ plan: MEDIA_PLAN })
    journalCreate(tables, MEDIA_PLAN.operations[0]!.operationKey, { id: testId('9', 1) })
    journalUpload(tables, testId('8', 1))
    const look = await selectAttachmentRecovery(client, RUN.runId, testId('e', 1), RUN.actorId)
    const stock = fakeExecutor()
    const resume = await selectRecovery(stock.client, RUN.runId, testId('c', 1), RUN.actorId)
    const only = (...ids: string[]) => verificationOnlySelection(client, RUN.runId, MEDIA_PLAN, ids)

    assert.isTrue(await only(look))
    assert.isFalse(await only(look, testId('8', 9)))
    assert.isFalse(await only())
    assert.isFalse(await verificationOnlySelection(stock.client, RUN.runId, STOCK_PLAN, [resume]))
  })

  test('an effects run’s checks are told from its resumes', async () => {
    const { plan, keys } = newRecordsPlan()
    const { apply, client, recover } = await effectsRun(plan, ([method, kind]) =>
      method === 'sendSupported' && kind === 'create_part'
        ? { status: 201, body: { pk: '8101' } }
        : undefined,
    )
    await apply()
    const only = (ids: string[]) => verificationOnlySelection(client, RUN.runId, plan, ids)
    const look = await recover(keys.createPart, 'verify_effect')

    assert.isTrue(await only([look]))
    await apply([look])
    const resume = await recover(keys.stock, 'resume_effect')
    assert.isFalse(await only([resume]))
    assert.isFalse(await only([look, resume]))
  })
})
