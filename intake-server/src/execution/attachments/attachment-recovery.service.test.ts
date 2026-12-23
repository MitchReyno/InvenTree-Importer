import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { STAGE_EFFECTS_BUILD } from '#/execution/effects/effects-plan.ts'
import {
  fakeExecutor,
  journalCreate,
  journalUpload,
  MEDIA_PLAN,
  RUN,
  STOCK_PLAN,
  TWO_FILE_PLAN,
} from '#test/support/fake-executor.ts'
import {
  attachmentVerificationOnly,
  selectAttachmentRecovery,
} from './attachment-recovery.service.ts'

const ARTIFACT = testId('e', 1)
const LINE = MEDIA_PLAN.operations[0]!.operationKey
const [UPLOAD, RETRY] = [testId('8', 1), testId('8', 2)]

/** A media run whose item exists, its photo uploaded as `uploads` say. */
function run(...uploads: Parameters<typeof journalUpload>[2][]) {
  const db = fakeExecutor({ plan: MEDIA_PLAN, activeRun: null })
  journalCreate(db.tables, LINE, { id: testId('9', 1) })
  uploads.forEach((upload, index) => {
    journalUpload(db.tables, [UPLOAD, RETRY][index]!, { attempt: index + 1, ...upload })
  })
  const recover = (artifact = ARTIFACT, actorId = RUN.actorId) =>
    selectAttachmentRecovery(db.client, RUN.runId, artifact, actorId)
  return { ...db, recover }
}

describe('attachment-recovery.service', () => {
  test('a file never stored is sent again; one that may be stored is only looked for', async () => {
    const untried = run()
    const unsent = run({ certainty: 'none' })
    const unknown = run({ certainty: 'none' }, { certainty: 'unknown' })

    for (const [db, kind, createIntent] of [
      [untried, 'repair_attachment', null],
      [unsent, 'repair_attachment', null],
      [unknown, 'verify_attachment', RETRY],
    ] as const) {
      const id = await db.recover()
      assert.deepInclude(db.tables.executor_attachment_recovery![0], {
        id,
        kind,
        create_intent_id: createIntent,
        cancel_version: 0n,
      })
      assert.strictEqual(db.tables.executor_guard![0]!.active_run, RUN.runId)
    }
  })

  test('needs the operator of the run, a file it has and the item to attach it to', async () => {
    const itemless = run()
    itemless.tables.executor_effect![0]!.certainty = 'unknown'
    const stockOnly = fakeExecutor({ plan: STOCK_PLAN })

    await expect(run().recover(ARTIFACT, testId('7', 3))).rejects.toThrow(
      'attachment_recovery_scope_mismatch',
    )
    await expect(
      selectAttachmentRecovery(stockOnly.client, RUN.runId, ARTIFACT, RUN.actorId),
    ).rejects.toThrow('attachment_recovery_scope_mismatch')
    await expect(run().recover(testId('e', 9))).rejects.toThrow(
      'attachment_destination_not_confirmed',
    )
    await expect(itemless.recover()).rejects.toThrow('attachment_destination_not_confirmed')
  })

  test('after the target is switched, a file may be looked for but not sent', async () => {
    const switchTarget = ({ tables, plan }: ReturnType<typeof run>) => {
      const id = testId('6', 1)
      const deployment_id = testId('b', 6)
      tables.executor_effects_cutover!.push({
        id,
        target_id: plan.targetId,
        deployment_id,
        build: STAGE_EFFECTS_BUILD,
      })
      tables.executor_effects_switch!.push({
        cutover_id: id,
        switched_at: '2026-01-01T00:00:00.000Z',
      })
    }
    const [unsent, unknown] = [run(), run({ certainty: 'unknown' })]
    switchTarget(unsent)
    switchTarget(unknown)

    await expect(unsent.recover()).rejects.toThrow('earlier_build_fenced')
    await unknown.recover()
    assert.strictEqual(unknown.tables.executor_attachment_recovery![0]!.kind, 'verify_attachment')
  })

  test('no file is sent while another may be stored', async () => {
    const { client, tables } = fakeExecutor({ plan: TWO_FILE_PLAN, activeRun: null })
    journalCreate(tables, LINE, { id: testId('9', 1) })
    journalCreate(tables, testId('c', 2), { id: testId('9', 2), remotePk: '7102' })
    journalUpload(tables, UPLOAD)

    await expect(
      selectAttachmentRecovery(client, RUN.runId, testId('e', 2), RUN.actorId),
    ).rejects.toThrow('attachment_create_not_recoverable')
  })

  test('a selection is read-only when every part of it only looks', async () => {
    const { client, recover, tables } = run()
    const repair = await recover()
    journalUpload(tables, UPLOAD)
    const look = await recover()
    const readOnly = (...ids: string[]) => attachmentVerificationOnly(client, RUN.runId, ids)

    assert.isTrue(await readOnly(look))
    assert.isFalse(await readOnly(look, repair))
    assert.isFalse(await readOnly(look, testId('8', 9)))
    assert.isFalse(await readOnly())
  })
})
