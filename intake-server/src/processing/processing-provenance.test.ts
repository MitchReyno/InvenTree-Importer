import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { processingSubjectScope } from '#/processing/model.ts'
import { catalogueSources, valueSourceEntries } from '#/processing/provenance.ts'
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

  test('an Examine output resolves its values’ sources to the entries it relies on, each once', () => {
    const label = randomUUID()
    const unused = randomUUID()
    const note = randomUUID()
    const reading = (id: string) => ({
      kind: 'evidence_observation' as const,
      evidence_observation_id: id,
    })
    const facts = {
      schema_version: 'examine-facts/1' as const,
      subject_id: randomUUID(),
      summary: 'Ten in the tube.',
      sources: [],
      relies_on: {
        fields: ['quantity' as const],
        sources: [
          { ...reading(unused), revision: '1' },
          { ...reading(label), revision: '2' },
          { kind: 'note' as const, note_id: note, text_sha256: 'a'.repeat(64) },
        ],
      },
      quantity: {
        value: '10',
        basis: 'Printed on the tube.',
        confidence: 'high' as const,
        sources: [reading(label), { kind: 'note' as const, note_id: note }],
      },
      date_code: {
        value: '2318',
        confidence: 'medium' as const,
        sources: [reading(label)],
      },
    }
    assert.deepEqual(valueSourceEntries(facts as never), [
      { ...reading(label), revision: '2' },
      { kind: 'note', note_id: note, text_sha256: 'a'.repeat(64) },
    ])
    // Research and Images name their sources directly.
    assert.deepEqual(valueSourceEntries({ ...facts, schema_version: 'images/1' } as never), [])
  })
})
