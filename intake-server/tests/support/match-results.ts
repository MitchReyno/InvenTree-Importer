import type { MatchBindingDto, MatchIdentityDto, MatchPartCandidateDto } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import type { MatchResult } from '#/processing/match/outcome.ts'
import type { processingMatches } from '#/processing/match/schema.ts'
import type { Row } from './fake-tables.ts'

export const LOT = testId('a', 1)
export const PROPOSAL = testId('b', 1)

/** An existing Part found by its MPN and maker, lacking nothing. */
export function partCandidate(
  overrides: Partial<MatchPartCandidateDto> = {},
): MatchPartCandidateDto {
  return {
    kind: 'part',
    part: { pk: '144', name: '10k resistor 0603', ipn: 'RES-0144', has_image: true },
    verdict: 'exact',
    matched_by: [
      {
        key: { kind: 'mpn', mpn: 'RC0603FR-0710KL', manufacturer: 'Yageo' },
        reason: 'mpn_and_manufacturer',
      },
    ],
    missing: [],
    parameters_known: true,
    stock: [],
    ...overrides,
  }
}

/** Another batch's lot that matched by the same key. */
export const lotCandidate = {
  kind: 'lot' as const,
  batch_id: testId('c', 1),
  batch_title: 'Other batch',
  lot_id: testId('a', 2),
  lot_label: 'Reel',
  matched_by: partCandidate().matched_by,
}

/** A remote search that found nothing. */
export function matchResult(overrides: Partial<MatchResult> = {}): MatchResult {
  return {
    schema_version: 'bench-intake-match-result/1',
    lot_id: LOT,
    generation: '2',
    target_context_id: testId('d', 1),
    searched: 'remote',
    keys: [{ kind: 'mpn', mpn: 'RC0603FR-0710KL', manufacturer: 'Yageo' }],
    candidates: [],
    verdict: 'none',
    notes: [],
    ...overrides,
  }
}

/** A lot's binding in Capture: nothing chosen for it. */
export const UNBOUND: MatchBindingDto = {
  part_subject_id: null,
  part_pk: null,
  operator: false,
  draft: null,
}

/** The Match row as stored, of a lot cleared by its first search. */
export function storedMatch(lot_id: string, identity: MatchIdentityDto, change: Row = {}): Row {
  return {
    lot_id,
    batch_id: testId('c', 2),
    search_generation: '1',
    settled_generation: '1',
    outcome_revision: '1',
    state: 'clear',
    waits: [],
    identity_bytes: Buffer.from(canonicalRecord(identity)),
    binding: UNBOUND,
    question_id: null,
    updated_at: '2026-01-01 00:00:00+00',
    identity_revision: '1',
    identity_content_digest: null,
    ...change,
  }
}

/** A lot's Match row, settled on its first search and nothing decided. */
export function matchRow(
  identity: MatchIdentityDto,
  fields: Partial<typeof processingMatches.$inferSelect> = {},
): typeof processingMatches.$inferSelect {
  return {
    lotId: LOT,
    batchId: testId('c', 2),
    searchGeneration: 1n,
    settledGeneration: 1n,
    outcomeRevision: 0n,
    state: 'searching',
    waits: ['research', 'images'],
    identityBytes: Buffer.from(canonicalRecord(identity)),
    binding: UNBOUND,
    questionId: null,
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    identityRevision: 1n,
    identityContentDigest: null,
    ...fields,
  }
}
