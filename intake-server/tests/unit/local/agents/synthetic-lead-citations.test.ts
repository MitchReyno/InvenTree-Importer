import { test } from 'node:test'
import assert from 'node:assert/strict'
import { withinLimits } from '#/agents/session/synthetic-lead.ts'

const idOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

/** `count` readings, each on its own photo, with markings `width` characters long. */
const readings = (count: number, width = 8) =>
  Array.from({ length: count }, (_, n) => ({
    id: idOf(n),
    marking: 'M'.repeat(width),
    revision: '1',
    evidenceId: `photo-${n}`,
  }))

test('an identity cites at most 99 readings, the first ones given', () => {
  const kept = withinLimits(readings(150), new Map())
  assert.deepEqual(
    kept.map((reading) => reading.id),
    readings(99).map((reading) => reading.id),
  )
})

test('long markings stop the citations at the byte budget, before the reading cap', () => {
  const kept = withinLimits(readings(150, 400), new Map())
  assert.ok(kept.length > 0 && kept.length < 99, `kept ${kept.length}`)
  assert.deepEqual(
    kept.map((reading) => reading.id),
    readings(kept.length).map((reading) => reading.id),
  )
  const cited = kept.map((reading) => [
    { observation_id: reading.id, text: [reading.marking] },
    {
      kind: 'evidence_observation',
      evidence_observation_id: reading.id,
      revision: reading.revision,
    },
  ])
  assert.ok(Buffer.byteLength(JSON.stringify(cited)) <= 24 * 1024)
})

test('a note shared by several readings is paid for once', () => {
  const many = readings(150, 120)
  const shared = new Map(many.map((reading) => [reading.evidenceId, { id: 'one note' }]))
  const ownNotes = new Map(many.map((reading) => [reading.evidenceId, { id: reading.id }]))
  const withShared = withinLimits(many, shared).length
  const withOwn = withinLimits(many, ownNotes).length
  assert.ok(withShared > withOwn, `shared ${withShared}, own ${withOwn}`)
  const withNone = withinLimits(many, new Map()).length
  assert.ok(
    withShared <= withNone && withShared >= withNone - 1,
    `shared ${withShared}, none ${withNone}`,
  )
})
