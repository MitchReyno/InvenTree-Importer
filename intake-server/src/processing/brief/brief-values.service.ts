import type { PoolClient } from 'pg'
import {
  lotOutcomes,
  RELIED_VALUE_FIELDS,
  type BriefEntryDto,
  type CaptureSnapshotDto,
  type ValueUse,
} from '@invimport/contracts'
import { readAgentSettings } from '#/agents/settings.service.ts'
import type { CaptureBinding } from '#/capture/model.ts'
import { notCurrent } from '#/processing/identity-basis.service.ts'
import { lotValues, type LatestFacts, type LotValue } from '#/processing/lot-values.ts'
import { latestFacts } from '#/processing/lot-values.service.ts'
import { selectProposalsWithStale } from '#/processing/proposals.repository.ts'
import { withLatestFacts } from '#/processing/value-notices.ts'

export type BriefValuesEntry = Extract<BriefEntryDto, { kind: 'values' }>

async function isCurrent(client: PoolClient, proposalId: string) {
  const rows = await selectProposalsWithStale(client, [proposalId])
  return !rows.rows[0].stale && !(await notCurrent(client, [proposalId])).has(proposalId)
}

/** Who gave a value, as the entry names them. */
function giver({ from }: LotValue) {
  if (!from) {
    return null
  }
  return from.kind === 'operator'
    ? { kind: 'operator' as const }
    : { kind: 'agent' as const, stage: 'examine' as const, proposal_id: from.proposal_id }
}

/**
 * The lot's four facts in force, each with its reference and how Review uses it now. A value stays
 * in force while its record awaits a recount or a corrected reading, though Review uses none of
 * that record: it is given as blank. So is Examine's value where the operator has kept it out of the
 * lot without giving another: a quantity “Not selected”, or a detail merged lots disagree on.
 */
export async function briefValues(
  client: PoolClient,
  binding: CaptureBinding,
  capture: CaptureSnapshotDto,
  lotId: string,
): Promise<BriefValuesEntry> {
  const latest = (await latestFacts(client, capture.id, [lotId])).get(lotId)
  const used = latest && (await isCurrent(client, latest.id)) ? [latest] : []
  const uses = await fieldUses(client, binding, capture, lotId, used)
  const inForce = lotValues(capture, lotId, latest)
  const entry = {
    kind: 'values',
    lot_id: lotId,
    values: RELIED_VALUE_FIELDS.map((field) => {
      const value = inForce[field]
      return {
        field,
        value: value.value,
        from: giver(value),
        used: value.from?.kind === 'operator' ? 'accepted' : (uses.get(field) ?? 'blank'),
        ref: value.ref,
      }
    }),
  }
  // Each slot holds its own forms, which only the schema tells apart: `projectBrief` checks them.
  return entry as unknown as BriefValuesEntry
}

/** How Review uses Examine's value for each of the lot's facts, from the record it reads, if any. */
async function fieldUses(
  client: PoolClient,
  binding: CaptureBinding,
  capture: CaptureSnapshotDto,
  lotId: string,
  facts: readonly LatestFacts[],
): Promise<ReadonlyMap<string, ValueUse>> {
  if (!facts.length) {
    return new Map()
  }
  const settings = await readAgentSettings(client, binding)
  const input = { capture, processing: withLatestFacts({ jobs: [] }, facts) }
  return new Map(
    lotOutcomes(input, lotId, settings).map(({ field, outcome }) => [
      field.key,
      outcome.from === 'operator' ? 'blank' : outcome.used,
    ]),
  )
}
