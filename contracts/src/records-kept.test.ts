import { assert, describe, test } from 'vitest'
import type { BatchRecordDto, ProcessingSnapshotDto } from './index.ts'
import { keptOutputs, withKeptOutputs } from './records-kept.ts'
import { id, processing, proposal, research, researchJob } from '../tests/support/lot-fields.ts'

const read = (kept: object) =>
  processing([
    researchJob(proposal(800, research({})), { ...proposal(810, research({})), ...kept }),
  ]) as ProcessingSnapshotDto

const KEPT = { kept_from: id(790), kept_under: '4', patched_fields: ['name'] }

/** What each part of a record that can name an output says of one. */
const naming = {
  fields: (proposal_id: string) => [{ origin: { kind: 'step', step: 'research', proposal_id } }],
  proposed_values: (proposal_id: string) => [{ field: 'name', proposal_id }],
  identity: (proposal_id: string) => ({ mpn: { value: 'LM317T', proposal_id } }),
}

const record = (part: keyof typeof naming, proposalId: string) =>
  ({ key: 'part:1', fields: [], [part]: naming[part](proposalId) }) as unknown as BatchRecordDto

describe('the kept outputs a record names', () => {
  for (const part of ['fields', 'proposed_values', 'identity'] as const) {
    test(`are those its ${part} come from`, () => {
      const kept = keptOutputs(read(KEPT))
      assert.deepEqual(withKeptOutputs(record(part, id(810)), kept).kept_outputs, [
        { proposal_id: id(810), step: 'research', lot_id: id(110), job_id: id(701), ...KEPT },
      ])
      assert.notProperty(withKeptOutputs(record(part, id(800)), kept), 'kept_outputs')
    })
  }

  test('are none where nothing was kept, or nothing was read', () => {
    assert.strictEqual(keptOutputs(read({})).size, 0)
    assert.strictEqual(keptOutputs(undefined).size, 0)
  })
})
