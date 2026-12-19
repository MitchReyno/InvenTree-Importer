import { assert, describe, test } from 'vitest'
import { validate } from '@invimport/contracts'
import { RESULT_PROJECTION_BYTES, sealed } from '#/processing/model.ts'
import {
  MAX_JOB_RESULTS,
  MAX_PROCESSING_SNAPSHOT_BYTES,
  SESSION_RESULT_BUDGET_BYTES,
} from '#/processing/limits.ts'

let next = 0
const id = () => `5a1e2f30-41bc-4d7e-a9f0-${(next++).toString(16).padStart(12, '0')}`
const DIGEST = 'a'.repeat(64)

/** One lot's full-size identity and two facts records: the first and one correction. */
function lotOutputs() {
  const lotId = id()
  const photo = { kind: 'media_version', evidence_id: id(), version_id: id(), sha256: DIGEST }
  const back = { kind: 'media_version', evidence_id: id(), version_id: id(), sha256: DIGEST }
  const observations = [0, 1, 2].map(() => ({
    kind: 'evidence_observation',
    evidence_observation_id: id(),
    revision: '1',
  }))
  const set = { kind: 'observation_set', lot_id: lotId, version: '3' }
  const reading = (index: number) => ({
    kind: 'evidence_observation',
    evidence_observation_id: observations[index].evidence_observation_id,
  })
  const pictured = { kind: 'media_version', version_id: photo.version_id }
  const relied = [photo, back, ...observations, set]
  const identity = {
    schema_version: 'examine-identity/2',
    subject_id: lotId,
    summary:
      'A tube of LM317T adjustable regulators in TO-220, National Semiconductor logo, 1998 date code.',
    sources: [photo, back],
    relies_on: { fields: ['identity'], sources: relied },
    markings: [
      { observation_id: observations[0].evidence_observation_id, text: ['LM317T', 'NS 9812'] },
      { observation_id: observations[1].evidence_observation_id, text: ['5962-01-123-4567'] },
    ],
    candidates: [
      {
        mpn: 'LM317T',
        manufacturer: 'National Semiconductor',
        type: 'Adjustable linear regulator',
        description: '1.5 A positive adjustable regulator, TO-220',
        confidence: 'high',
        reason: 'Printed plainly on every part.',
        sources: [reading(0), pictured],
      },
      {
        mpn: 'LM317T/NOPB',
        manufacturer: 'Texas Instruments',
        confidence: 'low',
        reason: 'Current ordering code for the same die.',
        sources: [reading(0)],
      },
    ],
    maker: {
      name: 'National Semiconductor',
      method: 'logo_match',
      logo_id: 'national-semiconductor',
      confidence: 'medium',
      sources: [reading(0)],
    },
    nsn: { value: '5961-01-123-4567', confidence: 'high', sources: [reading(1)] },
    match_notes: [
      {
        kind: 'alias',
        text: 'NS house marking for the LM317T.',
        key: { kind: 'house_number', value: 'NS9812' },
      },
    ],
  }
  const facts = (count: string) => ({
    schema_version: 'examine-facts/1',
    subject_id: lotId,
    summary: 'Fifty regulators in a sealed anti-static tube; the label gives the count.',
    sources: [photo, back],
    relies_on: { fields: ['quantity'], sources: relied },
    quantity: {
      value: count,
      basis: 'Printed on the tube label as QTY 50, and 50 parts are visible.',
      confidence: 'high',
      sources: [reading(1), pictured],
    },
    packaging: {
      value: { kind: 'Anti-static tube', seal: 'sealed' },
      confidence: 'high',
      sources: [pictured],
    },
    date_code: {
      value: '9812',
      confidence: 'medium',
      sources: [reading(0)],
      alternatives: [{ value: '9817', confidence: 'low', sources: [reading(0)] }],
    },
    condition: {
      value: 'New old stock, unused',
      confidence: 'medium',
      sources: [pictured],
      why: 'Leads are bright and straight.',
    },
    nos_signals: {
      value: ['1998 date code', 'Original factory tube'],
      confidence: 'medium',
      sources: [reading(2)],
    },
  })
  return [identity, facts('50'), facts('48')]
}

describe('limits', () => {
  test('33 lots, each with an identity and a corrected facts record, fit the retained budget', () => {
    const outputs = Array.from({ length: 33 }, lotOutputs).flat()
    // Counted as `requireRoom` counts a publish: the sealed value plus its projection allowance.
    const retained = outputs.reduce((total, value) => {
      validate('StageProposal', value)
      return total + sealed(value).bytes.length + RESULT_PROJECTION_BYTES
    }, 0)
    assert.strictEqual(outputs.length, 99)
    assert.ok(outputs.length <= MAX_JOB_RESULTS)
    assert.ok(
      retained <= SESSION_RESULT_BUDGET_BYTES,
      `${retained} B retained exceeds the ${SESSION_RESULT_BUDGET_BYTES} B budget`,
    )
    // The budget leaves the rest of the snapshot for what surrounds the results.
    assert.ok(SESSION_RESULT_BUDGET_BYTES < MAX_PROCESSING_SNAPSHOT_BYTES)
  })
})
