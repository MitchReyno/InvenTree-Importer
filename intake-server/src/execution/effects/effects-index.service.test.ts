import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { effectsRun, LATER_RUN, recordsOf } from '#test/support/effects-run.ts'
import { RUN } from '#test/support/fake-executor.ts'
import type { Instead } from '#test/support/fake-inventory.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import {
  indexedSupportedOperations,
  requirePriorPart,
  requirePriorRecord,
  requireSupportedIndex,
  reusedRecordsUsable,
} from './effects-index.service.ts'

useSystemClock()

/** An approved run of new records, and what its index says of its plan. */
async function indexed() {
  const { plan, keys } = newRecordsPlan()
  const run = await effectsRun(plan)
  return { ...run, keys, check: () => requireSupportedIndex(run.client, RUN.runId, plan) }
}

/** A run that made its records, and a later plan of the source that uses them. */
async function reusing() {
  const planned = newRecordsPlan()
  let lost: ReturnType<Instead>
  const first = await effectsRun(planned.plan, ([method]) =>
    method === 'readSupported' ? lost : undefined,
  )
  await first.apply()
  const records = await recordsOf(first, planned)
  const { plan } = newRecordsPlan({ earlier: records, lines: 20 })
  /** Looks for one of the first run's records, and does not find it. */
  const loseRecord = async (key: string) => {
    lost = { status: 404, body: {} }
    await first.apply([await first.recover(key, 'verify_effect')])
  }
  return { ...first, keys: planned.keys, records, later: plan, loseRecord }
}

describe('effects-index.service', () => {
  test('every effect and line is indexed once, with the records it will make', async () => {
    const { plan, tables, check } = await indexed()

    await check()

    assert.lengthOf(tables.executor_supported_operation!, plan.effects.length + 2)
    assert.sameMembers(
      indexedSupportedOperations(plan).map(({ key }) => key),
      tables.executor_supported_operation!.map((row) => row.operation_key),
    )
    assert.lengthOf(tables.executor_part_identity!, 1)
    assert.deepEqual(
      tables.executor_record_identity!.map((row) => row.kind),
      ['location', 'company'],
    )
    assert.lengthOf(tables.executor_part_transfer!, 1)
  })

  test('an index that no longer matches its plan is refused', async () => {
    const other = Buffer.from('{}')
    for (const [table, change, code] of [
      ['executor_supported_operation', { kind: 'create_part' }, 'supported_index_mismatch'],
      ['executor_supported_operation', { spec_bytes: other }, 'retained_bytes_corrupt'],
      [
        'executor_supported_operation',
        { spec_bytes: other, spec_digest: sha256(other) },
        'supported_index_mismatch',
      ],
      ['executor_part_identity', { spec_digest: sha256('other') }, 'part_identity_missing'],
      ['executor_part_identity', { run_id: LATER_RUN.runId }, 'part_identity_missing'],
      ['executor_record_identity', { spec_digest: sha256('other') }, 'record_identity_missing'],
      [
        'executor_part_transfer',
        { artifact_key: testId('e', 9) },
        'part_transfer_authority_missing',
      ],
    ] as const) {
      const { tables, check } = await indexed()
      Object.assign(tables[table]![0]!, change)
      await expect(check(), `${table} ${Object.keys(change)}`).rejects.toThrow(code)
    }
    const { tables, check } = await indexed()
    tables.executor_supported_operation!.pop()
    await expect(check()).rejects.toThrow('supported_index_missing')
  })

  test('a record cannot be made twice for one source', async () => {
    const { approveLater } = await reusing()

    await expect(approveLater(newRecordsPlan({ lines: 20 }).plan)).rejects.toThrow()
  })

  describe('a plan using an earlier run’s records', () => {
    test('is approved for exactly what that run made', async () => {
      const { approveLater, client, later, tables } = await reusing()

      await approveLater(later)

      await requireSupportedIndex(client, LATER_RUN.runId, later)
      assert.isTrue(await reusedRecordsUsable(client, later))
      // The records keep the identity of the run that made them.
      assert.lengthOf(tables.executor_part_identity!, 1)
      assert.lengthOf(tables.executor_record_identity!, 2)
    })

    test('is refused for another record, create or run', async () => {
      const { client, later, records } = await reusing()
      for (const [change, code] of [
        [{ pk: '8102' }, 'prior_part_unconfirmed'],
        [{ intentId: testId('9', 9) }, 'prior_part_binding_invalid'],
        [{ runId: LATER_RUN.runId }, 'prior_part_binding_invalid'],
      ] as const) {
        const [{ subjectId, specDigest }] = later.parts
        await expect(
          requirePriorPart(client, later, subjectId, specDigest, { ...records.part, ...change }),
        ).rejects.toThrow(code)
      }
      for (const [change, code] of [
        [{ pk: '12002' }, 'prior_record_unconfirmed'],
        [{ intentId: testId('9', 9) }, 'prior_record_unconfirmed'],
        [{ runId: LATER_RUN.runId }, 'prior_record_binding_invalid'],
      ] as const) {
        const [{ draftId, specDigest }] = later.locations!
        await expect(
          requirePriorRecord(client, later, draftId, specDigest, {
            ...records.location!,
            ...change,
          }),
        ).rejects.toThrow(code)
      }
    })

    test('is refused when the record was described differently', async () => {
      const { client, later, records } = await reusing()
      const [{ subjectId }] = later.parts
      const [{ draftId }] = later.locations!
      const other = sha256('other').toString('hex')

      await expect(requirePriorPart(client, later, subjectId, other, records.part)).rejects.toThrow(
        'prior_part_binding_invalid',
      )
      await expect(
        requirePriorRecord(client, later, draftId, other, records.location!),
      ).rejects.toThrow('prior_record_binding_invalid')
    })

    test('may use a Part whose own reply proved nothing, once a check has found it', async () => {
      const { plan, keys } = newRecordsPlan()
      const partial = { status: 201, body: { pk: '8101' } }
      const { apply, client, recover, state } = await effectsRun(plan, ([method, kind]) =>
        method === 'sendSupported' && kind === 'create_part' ? partial : undefined,
      )
      await apply()
      const [{ subjectId, specDigest }] = plan.parts
      const { createIntentId } = await state(keys.createPart)
      const prior = { runId: RUN.runId, intentId: createIntentId!, pk: '8101' }
      const reuse = () => requirePriorPart(client, plan, subjectId, specDigest, prior)
      await expect(reuse()).rejects.toThrow('prior_part_unconfirmed')

      await apply([await recover(keys.createPart, 'verify_effect')])

      await reuse()
    })

    test('is refused once that record was looked for and not found', async () => {
      const { approveLater, client, keys, later, loseRecord } = await reusing()
      await loseRecord(keys.createLocation)

      assert.isFalse(await reusedRecordsUsable(client, later))
      await expect(approveLater(later)).rejects.toThrow('prior_record_unconfirmed')
    })

    test('is still read, once approved, when that record is later found gone', async () => {
      const { applyRun, approveLater, client, keys, later, loseRecord } = await reusing()
      await approveLater(later)
      await applyRun(LATER_RUN.runId, later)

      await loseRecord(keys.createLocation)

      assert.isFalse(await reusedRecordsUsable(client, later))
      await requireSupportedIndex(client, LATER_RUN.runId, later)
    })

    test('writes stock without a supplier only Parts name, which their own creates read', async () => {
      const { client, keys, later, loseRecord } = await reusing()
      await loseRecord(keys.createCompany)

      assert.isFalse(await reusedRecordsUsable(client, later))
      const companies = later.companies!.map((item) => ({ ...item, onlyForParts: true as const }))
      assert.isTrue(await reusedRecordsUsable(client, { ...later, companies }))
    })
  })
})
