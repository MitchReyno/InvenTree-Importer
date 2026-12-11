import { test } from 'node:test'
import assert from 'node:assert/strict'
import { withinLimits } from '#/agents/session/synthetic-lead.ts'

const idOf = (kind: number, n: number) =>
  `00000000-0000-4000-8${kind}00-${String(n).padStart(12, '0')}`

// A reading's marking is at most 256 characters (EvidenceReadings in @invimport/contracts), and a
// lot at most 100 observations (capture/evidence-observations.ts).
const MAX_MARKING = 256
const MAX_LOT = 100

/**
 * `count` readings with distinct markings `width` characters long, on `photos` photos in turn,
 * as a lead records them one by one: a batch starts at revision 1 and each write commits the next.
 */
const readings = (count: number, width = 8, photos = count) =>
  Array.from({ length: count }, (_, n) => ({
    id: idOf(1, n),
    marking: String(n).padStart(width, 'M'),
    revision: String(n + 2),
    evidenceId: idOf(2, n % photos),
  }))

test('an identity cites at most 99 readings, the first ones given', () => {
  const kept = withinLimits(readings(MAX_LOT), new Map())
  assert.deepEqual(
    kept.map((reading) => reading.id),
    readings(99).map((reading) => reading.id),
  )
})

test('long markings stop the citations at the byte budget, before the reading cap', () => {
  const kept = withinLimits(readings(MAX_LOT, MAX_MARKING), new Map())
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
  // Each photo owns its one note, so readings share a note only when they share a photo; sixty
  // 120-character markings still fit in one 8,192-character note.
  const notesOf = (photos: number) =>
    new Map(Array.from({ length: photos }, (_, n) => [idOf(2, n), { id: idOf(3, n) }]))
  const onePhoto = readings(60, 120, 1)
  const ownPhotos = readings(60, 120)
  const withShared = withinLimits(onePhoto, notesOf(1)).length
  const withOwn = withinLimits(ownPhotos, notesOf(60)).length
  assert.ok(withShared > withOwn, `shared ${withShared}, own ${withOwn}`)
  const withNone = withinLimits(onePhoto, new Map()).length
  assert.ok(
    withShared <= withNone && withShared >= withNone - 1,
    `shared ${withShared}, none ${withNone}`,
  )
})
