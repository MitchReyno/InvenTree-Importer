import type { Pool, PoolClient } from 'pg'
import { strictJson } from '@invimport/contracts/json'
import { decodeStored, verifyBytes } from '#/digest.ts'
import { responsePk } from '#/execution/response.ts'
import { recordRow } from './answer-facts.service.ts'
import type { EffectsPlan } from './effects-plan.ts'
import type { SupportedState } from './effects-state.service.ts'
import { selectCheckReplies } from './lost-creates.repository.ts'
import { selectSupportedAssessments } from './supported-assessments.repository.ts'
import { selectSupportedCreateAttempts } from './supported-journal.repository.ts'

/** Whether a plan's line asks for no location, so InvenTree uses its Part's default one. */
function unplacedLine(line: EffectsPlan['operations'][number]) {
  return line.location === null && !line.locationOperationKey
}

/**
 * Where InvenTree has the item of each line that gives no location, by operation key: from the
 * latest check that read it, else the create's own reply. Null until one of them matches what was
 * sent, once a check finds the item changed or any step finds it or its Part deleted, and for
 * an item in no location.
 */
export async function placedStock(
  client: Pool | PoolClient,
  runId: string,
  plan: EffectsPlan,
  states: readonly SupportedState[],
): Promise<Map<string, string | null>> {
  const placed = new Map<string, string | null>(
    plan.operations.filter(unplacedLine).map((line) => [line.operationKey, null]),
  )
  const items = states.filter(
    ({ operationKey, remotePks, recordDeleted, parentDeleted }) =>
      placed.has(operationKey) && remotePks.length === 1 && !recordDeleted && !parentDeleted,
  )
  if (!items.length) {
    return placed
  }

  const checks = await selectSupportedAssessments(client, runId)
  const creates = await selectSupportedCreateAttempts(client, runId)
  for (const { operationKey, remotePks } of items) {
    const latest = checks.findLast(
      (check) => check.operationKey === operationKey && check.outcome !== 'unavailable',
    )
    if (latest && latest.outcome !== 'matches') {
      continue
    }
    const [read] = latest ? await selectCheckReplies(client, [latest.intentId]) : []
    const sent = creates.find(
      (create) => create.operationKey === operationKey && create.certainty === 'confirmed',
    )
    placed.set(operationKey, itemLocation(read ?? sent, remotePks[0]!))
  }
  return placed
}

interface Reply {
  responseBytes: Buffer | null
  responseDigest: Buffer | null
}

/** The location a retained reply gives an item, or null when it names none. */
function itemLocation(reply: Reply | undefined, pk: string) {
  if (!reply?.responseBytes || !reply.responseDigest) {
    return null
  }
  const { responseBytes, responseDigest } = reply
  return decodeStored(() => {
    verifyBytes(responseBytes, responseDigest)
    const parsed = strictJson(responseBytes.toString('utf8'))
    // A `/4` or `/5` create answers a list of one (`replyRules`).
    const row = Array.isArray(parsed) ? parsed[0] : recordRow(responseBytes, pk)
    const location = (row as Record<string, unknown> | null | undefined)?.location ?? null
    return location === null ? null : responsePk(location)
  })
}
