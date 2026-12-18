import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { processingSubjectScope } from '#/processing/model.ts'
import { catalogueSources } from '#/processing/provenance.ts'
import { manualInputFixture } from '#test/support/processing-input.ts'

useSystemClock()

describe('processing-provenance', () => {
  test('lot media closure includes exactly the lot and its linked Part', () => {
    const capture = manualInputFixture()
    const linkedPartId = randomUUID()
    const unrelatedPartId = randomUUID()
    capture.parts = [linkedPartId, unrelatedPartId].map((id) => ({
      id,
      label: 'Part',
      revision: '1',
      choice: { mode: 'unset' as const },
    }))
    capture.lots[0].part_subject_id = linkedPartId
    assert.deepEqual(
      processingSubjectScope(capture, capture.lots[0].id),
      [capture.lots[0].id, linkedPartId].sort(),
    )
    assert.deepEqual(processingSubjectScope(capture, linkedPartId), [linkedPartId])
  })

  test("an alternative parameter value's sources are checked like the value it was set against", () => {
    const used = { kind: 'note', note_id: randomUUID(), sha256: 'a'.repeat(64) }
    const other = { kind: 'note', note_id: randomUUID(), sha256: 'b'.repeat(64) }
    const proposal = {
      catalogue: {
        category: null,
        parameters: [
          {
            name: 'Voltage',
            value: '25 V',
            sources: [used],
            alternatives: [{ value: '35 V', sources: [other] }],
          },
        ],
      },
    } as unknown as Parameters<typeof catalogueSources>[0]
    expect(catalogueSources(proposal)).toEqual([used, other])
  })
})
