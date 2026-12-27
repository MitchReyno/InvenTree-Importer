import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { EXISTING_PART, existingPartPlan } from '#test/support/effects-run-plan.ts'
import { effectsRun, LATER_RUN, recordsOf, withholdDatasheet } from '#test/support/effects-run.ts'
import { RUN } from '#test/support/fake-executor.ts'
import type { Instead } from '#test/support/fake-inventory.ts'
import { caseNamed } from '#test/support/inventree-recordings.ts'
import { datasheetPlan } from '#test/support/manufacturer-datasheets.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import {
  priorPartTransfer,
  priorTransferComment,
  requirePartTransfers,
  retainPartTransfers,
} from './part-attachment-index.service.ts'

useSystemClock()

/** A finished run that uploaded a file, and a later plan for the same file and Part. */
async function uploaded(instead?: Instead) {
  const planned = newRecordsPlan({ makes: 'file' })
  const run = await effectsRun(planned.plan, instead)
  await run.apply()
  const records = await recordsOf(run, planned)
  const later = newRecordsPlan({ makes: 'file', earlier: records, lines: 20 })
  const find = (change: Partial<typeof later.transfer> = {}) =>
    priorPartTransfer(run.client, later.plan, { ...later.transfer, prior: null, ...change })
  return { ...run, planned, records, later, find }
}

describe('part-attachment-index.service', () => {
  test('a file already on the Part is found by the run that uploaded it', async () => {
    const { find, records } = await uploaded()

    assert.deepEqual(await find(), records.file)
  })

  test('the same file on another Part, or another file, is not it', async () => {
    const { find, later } = await uploaded()
    const { version } = later.transfer

    assert.isNull(await find({ part: '9000', destinationKey: 'existing:9000' }))
    assert.isNull(
      await find({ version: { ...version, blobDigest: sha256('other').toString('hex') } }),
    )
    // One already on this Part, named by its PK rather than by the run that made it.
    assert.isNotNull(await find({ part: '8101', destinationKey: 'existing:8101' }))
  })

  test('an upload never confirmed must be resolved first', async () => {
    const { find } = await uploaded(([method, given]) =>
      method === 'readPartAttachmentFile' && (given as { pk: string }).pk === '13001'
        ? { status: 503, body: {} }
        : undefined,
    )

    await expect(find()).rejects.toMatchObject({ code: 'part_transfer_history_unconfirmed' })
  })

  test('an upload deleted before it was confirmed is not planned again', async () => {
    const { find } = await uploaded(([method, given]) =>
      method === 'readPartAttachmentMetadata' && given === '13001'
        ? caseNamed('attachment_read_deleted').response
        : undefined,
    )

    await expect(find()).rejects.toMatchObject({
      code: 'part_transfer_history_unconfirmed',
      message: expect.stringContaining('was deleted in InvenTree'),
    })
  })

  test('a datasheet withheld from its Part can be sent again, once its run is over', async () => {
    const { plan, fills, steps } = existingPartPlan()
    const run = await effectsRun(plan)
    await withholdDatasheet(run.context, steps.datasheet)

    const again = () =>
      priorPartTransfer(run.client, plan, {
        ...newRecordsPlan().transfer,
        partSubjectId: fills.datasheet.partSubjectId,
        destinationKey: `existing:${EXISTING_PART}`,
        part: EXISTING_PART,
        partOperationKey: null,
        version: fills.datasheet.version,
      })
    await expect(again()).rejects.toMatchObject({ code: 'part_transfer_history_unconfirmed' })
    run.tables.executor_guard![0]!.active_run = null
    assert.isNull(await again())
  })

  test('a history its own approval does not bear out is refused', async () => {
    for (const [table, change, code] of [
      ['executor_part_transfer', { artifact_key: testId('e', 9) }, 'part_transfer_history_invalid'],
      ['executor_part_transfer', { version_id: testId('e', 9) }, 'part_transfer_history_invalid'],
      ['executor_part_transfer', { run_id: LATER_RUN.runId }, 'run_authority_missing'],
    ] as const) {
      const { find, tables } = await uploaded()
      Object.assign(tables[table]![0]!, change)
      await expect(find(), JSON.stringify(change)).rejects.toThrow(code)
    }
  })

  test('approval keeps each new upload, and none for a file already there', async () => {
    const { client, later, plan, tables } = await uploaded()
    assert.lengthOf(tables.executor_part_transfer!, 1)

    await requirePartTransfers(client, RUN.runId, plan as typeof later.plan)
    await retainPartTransfers(client, LATER_RUN.runId, later.plan)
    await requirePartTransfers(client, LATER_RUN.runId, later.plan)

    assert.lengthOf(tables.executor_part_transfer!, 1)
  })

  test('approval is refused when what was uploaded has changed since it was planned', async () => {
    const { client, later, records } = await uploaded()
    const [transfer] = later.plan.partAttachments
    const planned = (prior: typeof records.file | null) => ({
      ...later.plan,
      partAttachments: [{ ...transfer!, prior }],
    })

    for (const prior of [null, { ...records.file, pk: '13009' }]) {
      await expect(retainPartTransfers(client, LATER_RUN.runId, planned(prior))).rejects.toThrow(
        'part_transfer_history_changed',
      )
    }
  })

  test('an upload its run no longer indexes is refused', async () => {
    const { client, plan, later, tables } = await uploaded()
    tables.executor_part_transfer = []

    await expect(
      requirePartTransfers(client, RUN.runId, plan as typeof later.plan),
    ).rejects.toThrow('part_transfer_authority_missing')
  })

  test('the comment on an earlier file comes from the effect that sent it', async () => {
    const { client, records, tables } = await uploaded()
    const upload = tables.executor_supported_operation!.find(
      (row) => row.operation_key === records.file.operationKey,
    )!

    assert.isUndefined(await priorTransferComment(client, records.file))
    upload.kind = 'datasheet_fill'
    assert.strictEqual(await priorTransferComment(client, records.file), 'Datasheet')
    upload.kind = 'parameter'
    await expect(priorTransferComment(client, records.file)).rejects.toThrow(
      'part_transfer_history_invalid',
    )
  })

  test('a new Part’s datasheet is checked later against the comment it was given', async () => {
    const { plan } = datasheetPlan('new')
    const run = await effectsRun(plan)
    await run.apply()

    for (const transfer of plan.partAttachments) {
      const prior = await priorPartTransfer(run.client, plan, { ...transfer, comment: null })
      assert.strictEqual(await priorTransferComment(run.client, prior!), transfer.comment)
    }
  })
})
