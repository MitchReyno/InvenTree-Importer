/** The input a claim seals for a lot. One rule for the claim, and for every check of what it would take. */

import type { PoolClient } from 'pg'
import { validate } from '@invimport/contracts'
import type {
  AgentSettingsDto,
  CaptureSnapshotDto,
  MatchBindingDto,
  MatchOutcomeDto,
  SealedMatchDto,
} from '@invimport/contracts'
import { lotsPerSession, readAgentSettings } from '#/agents/settings.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import type { StageHolds } from '#/processing/field-questions.service.ts'
import { sealedMatchFor } from '#/processing/match-outcome.ts'
import { matchGate } from '#/processing/match/gate.service.ts'
import { pinsOf } from '#/processing/match/identity.service.ts'
import { decodeIdentity, readMatch, sameBinding } from '#/processing/match/state.service.ts'
import type { MatchRow } from '#/processing/match/state.service.ts'
import { fail, type LotGroupStage } from '#/processing/model.ts'
import { prepareSessionAttempt } from './session-attempts.service.ts'
import type { SessionProfileId } from './session-policy.ts'

/** What Match gives a lot's stage to start with. */
export interface ClaimTerms {
  pins: string[]
  match: SealedMatchDto
}

/**
 * What a claim seals of the lot's Match state now. Work queued again under the same outcome,
 * identity and binding keeps the mode it was `retained` with; a later decision can authorize
 * different work.
 */
export function claimTerms(
  row: MatchRow,
  { outcome, binding }: { outcome: { outcome: MatchOutcomeDto }; binding: MatchBindingDto },
  stage: LotGroupStage,
  retained: SealedMatchDto | null | undefined,
): ClaimTerms {
  const match: SealedMatchDto = {
    ...sealedMatchFor(outcome.outcome, stage, binding),
    identity_revision: row.identityRevision.toString(),
  }
  if (retained) {
    validate('SealedMatch', retained)
    if (
      retained.outcome?.revision === match.outcome?.revision &&
      retained.identity_revision === match.identity_revision &&
      sameBinding(retained.binding, match.binding)
    ) {
      if (retained.mode.stage !== stage) {
        throw new Error('retry_stage_mismatch')
      }
      match.mode = retained.mode
    }
  }
  return { pins: pinsOf(decodeIdentity(row)), match }
}

interface ClaimLot {
  jobId: string
  lotId: string
  stage: LotGroupStage
}

type LotMedia = Parameters<typeof prepareSessionAttempt>[5]

/** Seals the input of one lot of a claimed group, which names every lot of that group. */
export function sealClaimInput(
  client: PoolClient,
  config: ProcessingConfig,
  profileId: SessionProfileId,
  snapshot: CaptureSnapshotDto,
  lot: ClaimLot & ClaimTerms,
  media: LotMedia,
  {
    lotIds,
    settings,
    ...options
  }: {
    lotIds: string[]
    settings: AgentSettingsDto
    superseding?: boolean
    queuedStep?: { text: string | null }
  },
) {
  return prepareSessionAttempt(
    client,
    config,
    profileId,
    snapshot,
    { id: lot.jobId, subject_id: lot.lotId, stage: lot.stage },
    media,
    {
      ...options,
      lockSettings: false,
      settings,
      pinnedProposalIds: lot.pins,
      match: lot.match,
      group: { lot_ids: lotIds, lots_per_session: lotsPerSession(settings, lot.stage) },
    },
  )
}

/**
 * Seals the lot's input as its claim would in a session of its own, before the lot is queued. It
 * throws what sealing refuses, `processing_input_capacity` included, so a lot that passes isn't
 * refused for its size by a claim that finds the same inputs. The caller has checked that Match lets
 * the lot start.
 */
export async function sealLotAlone(
  client: PoolClient,
  config: ProcessingConfig,
  profileId: SessionProfileId,
  snapshot: CaptureSnapshotDto,
  lot: ClaimLot & {
    /** The match the lot would be queued again with. */
    retained: SealedMatchDto | null | undefined
  },
  media: LotMedia,
  {
    settings: given,
    lockSettings = true,
    holds,
    queuedStep,
  }: {
    settings?: AgentSettingsDto
    /** Off for a read, which takes no locks. */
    lockSettings?: boolean
    holds?: StageHolds
    /** The step text it would be queued with; the settings' own when left out. */
    queuedStep?: { text: string | null }
  } = {},
) {
  const row = await readMatch(client, lot.lotId)
  const gate = await matchGate(client, lot.lotId, lot.stage, undefined, undefined, holds)
  if (!row || !gate.allowed || !gate.outcome || !gate.binding) {
    return fail('match_waiting', 409)
  }
  const terms = claimTerms(
    row,
    { outcome: gate.outcome, binding: gate.binding },
    lot.stage,
    lot.retained,
  )
  const settings = given ?? (await readAgentSettings(client, config, lockSettings))
  return sealClaimInput(client, config, profileId, snapshot, { ...lot, ...terms }, media, {
    lotIds: [lot.lotId],
    settings,
    superseding: true,
    queuedStep,
  })
}
