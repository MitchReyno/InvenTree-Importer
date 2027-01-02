import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { ProcessingError } from '#/processing/model.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { captureInTransaction } from '#/capture/capture.service.ts'
import { decodeRecordBasis } from '#/execution/record-files/basis.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { fakeManualBatch, LOTS } from '#test/support/fake-manual-batch.ts'
import { BATCH } from '#test/support/fake-manual-run.ts'
import { newRecordsPlan } from '#test/support/new-records-plan.ts'
import { namingFiles, planWithBasis, preparationBasis } from './record-basis.service.ts'

useSystemClock()

const PREPARATION = testId('6', 1)
const { plan: base } = newRecordsPlan({ makes: 'stock' })
/** A plan whose one line is the fake batch's first lot. */
const plan = {
  ...base,
  effects: [],
  operations: [{ ...base.operations[0]!, operationKey: LOTS[0]! }],
}

describe('record-basis.service', () => {
  /** The operator's lots, with a Processing that can't be read unless `readable`. */
  async function world() {
    const fake = fakeManualBatch({
      routes: [
        {
          match: /^select .* from "processing_job" inner join "processing_lot_work"/,
          reply: () => {
            throw new ProcessingError('processing_capacity', 409)
          },
        },
        { match: /^RELEASE SAVEPOINT /, reply: () => [] },
      ],
    })
    const processing = {
      ...fake.config,
      profileId: 'shared-vm-agent/4',
    } as unknown as ProcessingConfig
    const { snapshot } = await captureInTransaction(fake.client, fake.config, BATCH)
    return { ...fake, processing, snapshot }
  }

  test('a plan names the basis kept for it, though Processing can’t be read', async () => {
    const { client, config, processing, snapshot } = await world()

    const named = await planWithBasis(client, config, processing, snapshot, plan)

    const digest = named.basis!.digest.toString('hex')
    assert.deepEqual(named.plan.recordFiles, { basisDigest: digest })
    const basis = decodeRecordBasis(named.basis!.bytes, digest)
    assert.deepEqual(basis.batch, { id: BATCH, name: snapshot.title })
    assert.deepEqual(
      basis.values[LOTS[0]!]!.find((value) => value.field === 'quantity'),
      { field: 'quantity', given_by: 'operator' },
    )
  })

  test('a preparation whose basis is gone, or isn’t the one its plan names, is refused', async () => {
    const { client, config, snapshot, tables } = await world()
    const named = await planWithBasis(client, config, undefined, snapshot, plan)
    const rows = (tables.manual_preparation_record_basis ??= [])

    await expect(preparationBasis(client, PREPARATION, named.plan)).rejects.toMatchObject({
      code: 'retained_preparation_corrupt',
    })
    rows.push({
      preparation_id: PREPARATION,
      basis_bytes: named.basis!.bytes,
      basis_digest: named.basis!.digest,
    })
    const kept = await preparationBasis(client, PREPARATION, named.plan)
    assert.strictEqual(kept?.batch.id, BATCH)
    const other = namingFiles(named.plan, { basisDigest: 'a'.repeat(64) })
    await expect(preparationBasis(client, PREPARATION, other)).rejects.toThrow()
  })
})
