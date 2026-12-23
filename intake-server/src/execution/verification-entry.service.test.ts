import { testId } from '@invimport/contracts/testing'
import type { TestHooks } from '@invimport/test-kit'
import { assert, describe, expect, test } from 'vitest'
import { inventoryTransport } from '#/inventory/transport.ts'
import { effectsRun } from '#test/support/effects-run.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { executorRun, ownedProfile, PHOTO_BYTES } from '#test/support/executor-run.ts'
import {
  fakeExecutor,
  fenceTarget,
  journalCreate,
  journalUpload,
  MEDIA_PLAN,
  photoReceipt,
  RUN,
  STOCK_PLAN,
} from '#test/support/fake-executor.ts'
import { selectAttachmentRecovery } from './attachments/attachment-recovery.service.ts'
import { selectRecovery } from './authority.service.ts'
import {
  readOnlyTransport,
  verificationOnlySelection,
  verifyEarlierRun,
} from './verification-entry.service.ts'

useSystemClock()

const ARTIFACT = testId('e', 1)

/** A media run whose upload got no answer, on a target switched to its stage deployment. */
async function earlier(t: TestHooks, { switched = true, stored = true } = {}) {
  const run = await executorRun(t, { plan: MEDIA_PLAN })
  const { client, pool, server, tables, deps, plan } = run
  journalCreate(tables, plan.operations[0]!.operationKey, { id: testId('9', 1) })
  journalUpload(tables, testId('8', 1))
  if (stored) {
    server.attachments.set('8101', { receipt: photoReceipt(), bytes: PHOTO_BYTES })
  }
  fenceTarget(tables, { switched })
  const look = await selectAttachmentRecovery(client, RUN.runId, ARTIFACT, RUN.actorId)
  const verify = (ids = [look], changes: Partial<Parameters<typeof verifyEarlierRun>[0]> = {}) =>
    verifyEarlierRun(
      { pool, profile: deps.profile, stopped: () => false, ...changes },
      RUN.runId,
      ids,
    )
  return { ...run, look, verify }
}

describe('verification-entry.service', () => {
  test('an earlier run’s lost upload is found by reading alone, and settles it', async (t) => {
    const { server, tables, verify, witnessed } = await earlier(t)

    const settled = await verify()

    assert.strictEqual(settled.state, 'settled_complete')
    assert.deepInclude(settled.attachments[0], { certainty: 'confirmed', remotePk: '8101' })
    assert.lengthOf(server.writes(), 0)
    assert.lengthOf(witnessed, 0)
    assert.isNull(tables.executor_guard![0]!.active_run)
  })

  test('an upload that is not there leaves the run as it was', async (t) => {
    const { server, verify } = await earlier(t, { stored: false })

    const settled = await verify()

    assert.strictEqual(settled.state, 'recovery_required')
    assert.lengthOf(server.writes(), 0)
  })

  test('until the switch, the earlier runner still serves the run', async (t) => {
    const { server, verify } = await earlier(t, { switched: false })

    await expect(verify()).rejects.toThrow('verification_entry_not_switched')
    assert.lengthOf(server.requests, 0)
  })

  test('only selected checks of this run are done, against its own server', async (t) => {
    const { server, tables, verify, look } = await earlier(t)
    const refused = 'verification_only_required'

    await expect(verify([])).rejects.toThrow(refused)
    await expect(verify([look, testId('8', 9)])).rejects.toThrow(refused)
    await expect(verify([look], { stopped: () => true })).rejects.toThrow('verification_stopping')
    await expect(
      verify([look], { profile: ownedProfile('http://127.0.0.1:1', MEDIA_PLAN) }),
    ).rejects.toThrow('apply_profile_mismatch')
    Object.assign(tables.executor_attachment_recovery![0]!, {
      kind: 'repair_attachment',
      create_intent_id: null,
    })
    await expect(verify()).rejects.toThrow(refused)
    assert.lengthOf(server.requests, 0)
  })

  test('a stock-only run has nothing to check this way', async () => {
    const { pool, plan } = fakeExecutor()
    const profile = ownedProfile('http://127.0.0.1:4310', plan)

    await expect(
      verifyEarlierRun({ pool, profile, stopped: () => false }, RUN.runId, [testId('8', 1)]),
    ).rejects.toThrow('verification_entry_unsupported_plan')
  })

  test('the transport it uses cannot send, whatever is added to it', async (t) => {
    const { deps, server, plan } = await earlier(t)
    const transport = {
      ...inventoryTransport(deps.profile),
      addedLater: async () => undefined,
    }
    const reads = readOnlyTransport(transport) as unknown as Record<string, () => Promise<unknown>>

    const allowed = Object.keys(transport).filter(
      (name) => reads[name] === (transport as unknown as typeof reads)[name],
    )
    assert.isTrue(
      allowed.every((name) => /^(current|list|match|probe|read|scan|server|verify)/.test(name)),
    )
    for (const name of Object.keys(transport).filter((name) => !allowed.includes(name))) {
      await expect(reads[name]!(), name).rejects.toThrow('verification_is_read_only')
    }
    assert.includeMembers(Object.keys(transport), ['sendStock', 'sendAttachment'])
    assert.notIncludeMembers(allowed, ['sendStock', 'sendAttachment', 'addedLater'])
    await readOnlyTransport(transport).read(plan, { kind: 'get_part', pk: '29' })
    assert.lengthOf(server.requests, 1)
  })

  test('a selection only checks when all of it does', async (t) => {
    const { client, look } = await earlier(t)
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
