import type { PoolClient } from 'pg'
import type { MatchKeyDto, MatchQuestionKindDto } from '@invimport/contracts'
import { claimsReader } from '#/execution/claims.service.ts'
import { approvedStock } from '#/execution/stock-outcome.service.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { companiesAgree, mpnKey, strongKey } from './keys.ts'
import { decodeRequest, type MatchRequest } from './state.service.ts'
import { selectCompetingLots, selectContributionApprovals } from './local-reads.repository.ts'

/** The operator and InvenTree target a contribution is read for. */
export type ContributionScope = Pick<ProcessingConfig, 'actorId' | 'targetId' | 'targetContextId'>

/** A stock operation that approved the lot's original contribution, and what came of it. */
export type ContributionApproval = {
  runId: string
  /** The batch the approving preparation belongs to, whose Changes list the run. */
  batchId: string
} & (ReadableContribution | { readable: false })

/** The approver's actor and target context are this operator's, so the run can be read. */
interface ReadableContribution {
  readable: true
  /** The stock item the run made or kept for it, and whether its create is still uncertain. */
  confirmedStock: string[]
  uncertain: boolean
}

/**
 * The approval that claims the lot's original contribution anywhere on the target, from this app's
 * retained execution journal: none once its round is over and never made the stock. The run is
 * readable only by the actor and target context that approved it.
 */
export async function contributionApprovals(
  client: PoolClient,
  config: ContributionScope,
  lotId: string,
): Promise<ContributionApproval[]> {
  const rows = await selectContributionApprovals(
    client,
    lotId,
    config.actorId,
    config.targetContextId,
    config.targetId,
  )
  const key = rows.rows[0]?.contribution_key
  if (key === undefined) {
    return []
  }
  const claims = await claimsReader(client).lots(config.targetId, [key])
  const live = claims.get(key)?.live?.runId
  const approvals: ContributionApproval[] = []
  for (const row of rows.rows.filter((item) => item.run_id === live)) {
    const approval = { runId: row.run_id, batchId: row.batch_id }
    // Another actor's run, or one under an earlier target context, isn't this operator's to read.
    approvals.push(
      row.readable
        ? {
            ...approval,
            readable: true,
            ...(await contributionStock(client, row.run_id, row.operation_key)),
          }
        : { ...approval, readable: false },
    )
  }
  return approvals
}

/** Whether a question was asked because a round claims the lot, and none does any more. */
export async function contributionReleased(
  client: PoolClient,
  config: ContributionScope,
  question: { kind: MatchQuestionKindDto; lotId: string },
) {
  return question.kind === 'contribution' && !(await roundClaims(client, config, question.lotId))
}

/** Whether an import round claims the lot: one that is running, or that added it. */
export async function roundClaims(client: PoolClient, config: ContributionScope, lotId: string) {
  return (await contributionApprovals(client, config, lotId)).length > 0
}

/** What became of an approved contribution, by the run's own state of its stock create. */
async function contributionStock(client: PoolClient, runId: string, operationKey: string) {
  const lines = await approvedStock(client, runId)
  const line = lines.find((operation) => operation.operationKey === operationKey)
  const uncertain = line?.certainty === 'unknown'
  return {
    confirmedStock: line?.remotePk && !uncertain ? [line.remotePk] : [],
    uncertain,
  }
}

/** Another batch's lot whose own search keys share a strong key with this one. */
export interface CompetingLot {
  batchId: string
  batchTitle: string
  lotId: string
  lotLabel: string
  matched: {
    key: MatchKeyDto
    reason: 'mpn_and_manufacturer' | 'type_and_manufacturer' | 'nsn_stock_tag' | 'ipn' | 'sku'
  }[]
}

const MAX_MATCHED_BY = 16

/**
 * At most this many other lots are compared with each search; with more, the search reports
 * itself incomplete rather than finding no competing lot.
 */
const COMPETING_LOT_SCAN = 10_000

/** Whether two strong keys name the same Part. */
function sameKey(left: MatchKeyDto, right: MatchKeyDto) {
  if (left.kind === 'mpn' && right.kind === 'mpn') {
    const manufacturers =
      left.manufacturer_pk !== undefined && right.manufacturer_pk !== undefined
        ? left.manufacturer_pk === right.manufacturer_pk
        : left.manufacturer !== undefined &&
          right.manufacturer !== undefined &&
          companiesAgree(left.manufacturer, right.manufacturer)
    return mpnKey(left.mpn) === mpnKey(right.mpn) && manufacturers
  }
  if (left.kind === 'type' && right.kind === 'type') {
    return (
      mpnKey(left.type) === mpnKey(right.type) &&
      companiesAgree(left.manufacturer, right.manufacturer)
    )
  }
  if (left.kind === 'nsn' && right.kind === 'nsn') {
    return left.nsn === right.nsn
  }
  if (left.kind === 'ipn' && right.kind === 'ipn') {
    return mpnKey(left.ipn) === mpnKey(right.ipn)
  }
  if (left.kind === 'sku' && right.kind === 'sku') {
    return mpnKey(left.sku) === mpnKey(right.sku)
  }
  return false
}

function competingReason(key: MatchKeyDto) {
  switch (key.kind) {
    case 'mpn':
      return 'mpn_and_manufacturer' as const
    case 'type':
      return 'type_and_manufacturer' as const
    case 'nsn':
      return 'nsn_stock_tag' as const
    case 'ipn':
      return 'ipn' as const
    case 'sku':
    case 'batch_code':
      return 'sku' as const
  }
}

/**
 * Lots no round claims, of this actor, target and context in other, unarchived batches whose latest
 * Match request, for an identity still current, shares a strong key with this lot's. Lots of the same batch are never competing:
 * two lots of one batch may well be the same Part.
 */
export async function competingLots(
  client: PoolClient,
  config: ProcessingConfig,
  request: MatchRequest,
): Promise<CompetingLot[] | 'incomplete'> {
  const strong = request.keys.filter(strongKey)
  if (!strong.length) {
    return []
  }
  const rows = await selectCompetingLots(
    client,
    request.batch_id,
    config.actorId,
    config.targetId,
    config.targetContextId,
    COMPETING_LOT_SCAN + 1,
  )
  // Every other lot is compared, or the search can't say none competes.
  if (rows.rows.length > COMPETING_LOT_SCAN) {
    return 'incomplete'
  }
  const found: (CompetingLot & { contributionKey: string; claimed: boolean })[] = []
  for (const row of rows.rows) {
    const keys = decodeRequest(row.request_bytes).keys.filter(strongKey)
    const matched = strong
      .filter((key) => keys.some((theirs) => sameKey(key, theirs)))
      .map((key) => ({ key, reason: competingReason(key) }))
      // The contract quotes at most 16 reasons per candidate.
      .slice(0, MAX_MATCHED_BY)
    if (matched.length) {
      found.push({
        batchId: row.batch_id,
        batchTitle: row.title,
        lotId: row.lot_id,
        lotLabel: row.label,
        matched,
        contributionKey: row.contribution_key,
        claimed: row.claimed,
      })
    }
  }
  const claims = await claimsReader(client).lots(
    config.targetId,
    found.filter((lot) => lot.claimed).map((lot) => lot.contributionKey),
  )
  return found
    .filter((lot) => !claims.get(lot.contributionKey)?.live)
    .map(({ contributionKey: _key, claimed: _claimed, ...lot }) => lot)
}
