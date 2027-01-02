import type { PoolClient } from 'pg'
import type { RevisionChangeDto, SealedMatchDto } from '@invimport/contracts'
import { itemsKeyed } from '#/agents/tools/inbox.service.ts'
import { batchRevision } from '#/capture/reads.service.ts'
import { notifyRevision, processingVisible } from './currentness.service.ts'
import { lineageFlags } from './flags/lot-flags.service.ts'
import { openLotQuestions } from './questions/question-closures.service.ts'
import { notCurrent } from './identity-basis.service.ts'
import {
  selectHeldLots,
  selectOutputsToDecide,
  type HeldLot,
} from './identity-notices.repository.ts'
import { notifyGroup } from './lot-groups.service.ts'
import { changedIdentityFields, pinsOf } from './match/identity.service.ts'
import { bindingContinues, effectiveMatch, identityPartsCurrent } from './match/modes.service.ts'
import {
  currentBinding,
  currentOutcome,
  decodeIdentity,
  identityContentAt,
  readMatch,
  type MatchRow,
} from './match/state.service.ts'
import { decodeSessionInput } from './session-input.ts'

/**
 * What a lot's sessions are told while its identity changes under them. A hold (`identity_hold`), on
 * the group's own lineage, stops work on the lot; a decision item, on the lot job's lineage, answers
 * it: Match's `match` item for a new revision, or an `identity_decision` item for the same one.
 *
 * A hold's key carries the search generation it was written at, and a decision's the generation it
 * settles or was asked at. A `search` hold is answered by a decision at its generation or later. A
 * `stale` hold only by a later one, since a search in flight settles the identity that went stale.
 */
type HoldCause = 'search' | 'stale'

const HOLD_REASON =
  "This lot's identity is no longer current. Stop work on it at the end of this turn and keep working on your other lots. You will be told when it can run again, with its identity and what to decide; until then it may wait a long time, for example while Research identifies it."

/**
 * A lot's own items wait while it is held, so once one is given its hold is over. A read lists holds
 * first, and an agent can otherwise take one given beside its answer as still in force.
 */
export const HOLD_OVER = 'Any hold on it is over, including one given with this item.'

const DECIDE_OUTPUTS =
  'For each output listed: keep it with keep_output if it still holds, patch what the change made wrong, or publish a revised one if most of it changed.'
const DECIDE_QUESTIONS =
  'For each open question listed: close it with close_question if the change answered it, made it invalid or made it redundant; otherwise leave it.'
const DECIDE_FLAGS = 'Withdraw each open flag listed that no longer holds, with flag.'

/** What a decision item asks of the session, for what its changes list. */
export function decideGuidance(changes: readonly RevisionChangeDto[]) {
  const lists = (kind: RevisionChangeDto['kind']) => changes.some((change) => change.kind === kind)

  return [
    lists('proposal') ? DECIDE_OUTPUTS : '',
    lists('open_question') ? DECIDE_QUESTIONS : '',
    lists('open_flag') ? DECIDE_FLAGS : '',
  ]
    .filter(Boolean)
    .join(' ')
}

/** The generation in a key of the form `<prefix>:<lot>:<generation>:…`. */
function generationIn(key: string) {
  return BigInt(key.split(':')[2]!)
}

/** The decision items a lot job's lineage has for the lot. */
function decisionsFor(client: PoolClient, jobId: string, lotId: string) {
  return itemsKeyed(client, jobId, [`match:${lotId}:`, `identity_decision:${lotId}:`])
}

/**
 * Whether a decision item answers a hold, by their keys. A search in flight settles the identity
 * that went stale, so a `stale` hold needs a later generation than its own.
 */
export function holdAnswered(hold: string, decisions: readonly string[]) {
  const at = generationIn(hold)
  const cause = hold.split(':')[3] as HoldCause
  return decisions
    .map(generationIn)
    .some((generation) => (cause === 'search' ? generation >= at : generation > at))
}

/** Whether the group has a hold for the lot that no decision item has answered. */
async function holdUnanswered(client: PoolClient, held: HeldLot) {
  const holds = await itemsKeyed(client, held.group_lineage, [`identity_hold:${held.lot_id}:`])
  if (!holds.length) {
    return false
  }
  const decisions = (await decisionsFor(client, held.job_id, held.lot_id)).map(({ key }) => key)
  return holds.some(({ key }) => !holdAnswered(key, decisions))
}

async function hold(client: PoolClient, held: HeldLot, row: MatchRow, cause: HoldCause) {
  if (await holdUnanswered(client, held)) {
    return
  }
  await notifyGroup(
    client,
    { lineageId: held.group_lineage },
    `identity_hold:${held.lot_id}:${row.searchGeneration}:${cause}`,
    { reason: HOLD_REASON, changes: [{ kind: 'identity_hold', lot_id: held.lot_id }] },
  )
}

/**
 * Holds, in each group working on them, the batch's lots whose identity stopped being current.
 * Called last by every path that can make one stale; it asks about every lot the batch's sessions
 * hold, so no path has to know which it touched.
 */
export async function holdStoppedLots(client: PoolClient, batchId: string) {
  if (!(await processingVisible(client))) {
    return
  }
  const { rows } = await selectHeldLots(client, { batchId })
  const lots = new Map<string, { row: MatchRow; sources: readonly string[] }>()
  for (const { lot_id: lotId } of rows) {
    const row = lots.has(lotId) ? undefined : await readMatch(client, lotId)
    if (row) {
      lots.set(lotId, { row, sources: pinsOf(decodeIdentity(row)) })
    }
  }
  const failing = await notCurrent(
    client,
    [...lots.values()].flatMap(({ sources }) => sources),
  )
  for (const held of rows) {
    const lot = lots.get(held.lot_id)
    if (lot?.sources.some((id) => failing.has(id))) {
      await hold(client, held, lot.row, 'stale')
    }
  }
}

/** The match a held lot's session works under now. */
function worksUnder(client: PoolClient, held: HeldLot): Promise<SealedMatchDto | undefined> {
  const manifest = decodeSessionInput(held.manifest_bytes, held.manifest_digest)
  return effectiveMatch(
    client,
    held.attempt_id,
    'match' in manifest ? manifest.match : undefined,
    held.lot_id,
  )
}

/**
 * What a decision item says beside its cause: the identity the session worked under and the lot's
 * now, each output to decide on, and the session's open questions and flags on the lot.
 */
export async function decisionChanges(
  client: PoolClient,
  row: MatchRow,
  jobId: string,
  from: string | undefined,
): Promise<{ changes: RevisionChangeDto[]; outputs: string[] }> {
  const to = row.identityRevision.toString()
  const earlier = from ?? to
  const fields =
    earlier === to
      ? []
      : changedIdentityFields(
          await identityContentAt(client, row.lotId, BigInt(earlier)),
          await identityContentAt(client, row.lotId, row.identityRevision, row.searchGeneration),
        )
  const outputs = await selectOutputsToDecide(client, jobId, row.lotId)
  const questions = await openLotQuestions(client, jobId, row.lotId)
  const flags = await lineageFlags(client, row.batchId, jobId)
  return {
    changes: [
      { kind: 'identity', lot_id: row.lotId, from: earlier, to, fields },
      ...outputs.rows.map(({ id, kind, reason }) => ({
        kind: 'proposal' as const,
        proposal_id: id,
        proposal_kind: kind,
        state: 'stale' as const,
        reason,
      })),
      ...questions.map(({ id, identity_revision: askedUnder }) => ({
        kind: 'open_question' as const,
        lot_id: row.lotId,
        question_id: id,
        ...(askedUnder ? { identity_revision: askedUnder } : {}),
      })),
      ...flags
        .filter((flag) => flag.lot_id === row.lotId)
        .map(({ id }) => ({ kind: 'open_flag' as const, lot_id: row.lotId, flag_id: id })),
    ],
    outputs: outputs.rows.map(({ id }) => id),
  }
}

/**
 * After a search request for the lot: holds the groups whose lot can't go on, or, when the lot's
 * identity says what it said before, tells their sessions what to decide. Holds come first, so a
 * hold this request writes is seen. `asker` is the job whose own amendment asked for the search.
 */
export async function tellSearchRequested(
  client: PoolClient,
  lotId: string,
  before: MatchRow | undefined,
  asker?: string,
) {
  const row = await readMatch(client, lotId)
  if (!row || !before) {
    return
  }
  const { rows } = await selectHeldLots(client, { lotId })
  if (!rows.length) {
    return
  }
  const current = await identityPartsCurrent(client, decodeIdentity(row))
  const advanced = row.identityRevision !== before.identityRevision
  for (const held of rows) {
    if (held.job_id === asker) {
      continue
    }
    const under = BigInt((await worksUnder(client, held))?.identity_revision ?? 0)
    if (!current || (advanced && under < row.identityRevision)) {
      await hold(client, held, row, 'search')
    }
  }
  if (!current || advanced) {
    return
  }
  const replaced = !before.identityBytes.equals(row.identityBytes)
  for (const held of rows) {
    await tellSameRevision(client, held, row, replaced)
  }
}

async function tellSameRevision(
  client: PoolClient,
  held: HeldLot,
  row: MatchRow,
  replaced: boolean,
) {
  const under = await worksUnder(client, held)
  // One still behind the lot's revision can't run yet: Match's item brings it there and answers its hold.
  if (BigInt(under?.identity_revision ?? row.identityRevision) < row.identityRevision) {
    return
  }
  const basis = (await currentOutcome(client, row))?.outcome.basis
  if (!bindingContinues(under?.binding, await currentBinding(client, row.lotId), basis)) {
    return
  }
  const { changes, outputs } = await decisionChanges(
    client,
    row,
    held.job_id,
    under?.identity_revision,
  )
  const listed = new Set(
    (await decisionsFor(client, held.job_id, row.lotId)).flatMap((item) => item.proposals),
  )
  const due =
    outputs.some((id) => !listed.has(id)) ||
    (!held.started && replaced) ||
    (await holdUnanswered(client, held))
  if (!due) {
    return
  }
  const revision = await batchRevision(client, row.batchId)
  await notifyRevision(
    client,
    held.job_id,
    `identity_decision:${row.lotId}:${row.searchGeneration}:${held.job_id}`,
    {
      fields: ['identity'],
      reason: [
        'The lot can be worked on again, with the same identifiers as before.',
        HOLD_OVER,
        outputs.length ? '' : 'There is no output to decide on.',
        decideGuidance(changes),
      ]
        .filter(Boolean)
        .join(' '),
      changes,
    },
    { origin: { by: 'app' }, briefRevision: revision.rows[0]!.revision },
  )
}
