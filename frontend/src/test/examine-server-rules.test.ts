import { describe, expect, it } from 'vitest'
import { examinedBatch, examinedFacts, examinedIdentity, examineIds } from './examine-records'
import { examineRefusals } from './examine-server-rules'

describe('examineRefusals', () => {
  it('takes the shared records as the server does', () => {
    expect(examineRefusals(examinedIdentity, examinedBatch)).toEqual([])
    expect(examineRefusals(examinedFacts, examinedBatch)).toEqual([])
  })

  it('refuses an identity resting on the lot’s facts, and a set at an old version', () => {
    const onFacts = {
      ...examinedIdentity,
      relies_on: {
        ...examinedIdentity.relies_on,
        sources: [
          ...examinedIdentity.relies_on.sources,
          { kind: 'proposal' as const, proposal_id: examineIds.facts },
        ],
      },
    }
    const batch = {
      ...examinedBatch,
      lots: [{ id: examineIds.lot, observation_set_version: '2' }],
    }

    expect(examineRefusals(onFacts, batch)).toEqual([
      'an identity does not rest on the lot’s facts',
      `lot ${examineIds.lot}'s observation set is not at version 1`,
    ])
  })

  it('refuses an undetermined identity without its lot’s observation set, but takes bare markings', () => {
    const markings = {
      schema_version: examinedIdentity.schema_version,
      subject_id: examinedIdentity.subject_id,
      summary: examinedIdentity.summary,
      sources: examinedIdentity.sources,
      markings: examinedIdentity.markings,
      candidates: [],
      relies_on: {
        fields: ['markings' as const],
        sources: examinedIdentity.relies_on.sources.filter(
          (source) => source.kind !== 'observation_set',
        ),
      },
    }

    expect(examineRefusals(markings, examinedBatch)).toEqual([])
    expect(
      examineRefusals(
        { ...markings, undetermined: { mpn: { why: 'The label is torn.' } } },
        examinedBatch,
      ),
    ).toEqual(['an identity relies on identity and its lot’s observation set'])
  })

  it('refuses a match note citing a note the batch lacks', () => {
    const noted = {
      ...examinedIdentity,
      match_notes: [
        {
          kind: 'alias' as const,
          text: 'Same packet as the reel.',
          sources: [
            { kind: 'note' as const, note_id: examineIds.evidence, text_sha256: 'd'.repeat(64) },
          ],
        },
      ],
    }

    expect(examineRefusals(noted, examinedBatch)).toEqual([
      `note ${examineIds.evidence} is not in the batch`,
    ])
  })

  it('refuses a note cited at a digest its text no longer has', () => {
    const noted = {
      ...examinedIdentity,
      match_notes: [
        {
          kind: 'alias' as const,
          text: 'Same packet as the reel.',
          sources: [
            { kind: 'note' as const, note_id: examineIds.evidence, text_sha256: 'd'.repeat(64) },
          ],
        },
      ],
    }
    const batch = {
      ...examinedBatch,
      notes: [{ id: examineIds.evidence, text: 'From the reel label.' }],
    }

    expect(examineRefusals(noted, batch)).toEqual([
      `note ${examineIds.evidence} has changed since it was cited`,
    ])
  })

  it('refuses a marking that names an observation outside the lot', () => {
    const outside = {
      ...examinedIdentity,
      markings: [{ ...examinedIdentity.markings[0], observation_id: examineIds.evidence }],
    }

    expect(examineRefusals(outside, examinedBatch)).toContain(
      `a marking names observation ${examineIds.evidence} outside the lot`,
    )
  })
})
