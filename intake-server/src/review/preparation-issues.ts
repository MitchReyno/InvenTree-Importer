import { randomUUID } from 'node:crypto'
import type { PoolClient, Pool } from 'pg'
import {
  validate,
  type ManualIssueDto,
  type PreparationIssuePageDto,
  type ManualPreparationResultDto,
} from '@invimport/contracts'
import { canonicalRecord, strictJson } from '@invimport/contracts/json'
import { sha256, verifyBytes } from '#/db/authority.ts'
import { fail, type CaptureBinding } from '#/capture/model.ts'
import { transaction } from '#/db/database.ts'
import { redactRuns } from './run-access.ts'
import { issue } from './model.ts'

type Groups = Extract<PreparationIssuePageDto, { kind: 'groups' }>['groups']

/** Store linked pages from last to first, so all links exist before the blocked result commits. */
async function pagesOf<T>(
  client: PoolClient,
  batchId: string,
  items: readonly T[],
  make: (slice: T[], next: string | null) => PreparationIssuePageDto,
) {
  let next: string | null = null
  for (let start = Math.floor((items.length - 1) / 40) * 40; start >= 0; start -= 40) {
    const page = make(items.slice(start, start + 40), next)
    validate('PreparationIssuePage', page)
    const bytes = Buffer.from(canonicalRecord(page))
    const id = randomUUID()
    await client.query(
      'INSERT INTO manual_preparation_issue_page(id,batch_id,page_bytes,page_digest) VALUES ($1,$2,$3,$4)',
      [id, batchId, bytes, sha256(bytes)],
    )
    next = id
  }
  if (!next) {
    throw new Error('empty_preparation_issue_page')
  }
  return next
}

/** Keep ordinary responses inline. Overflow preserves every issue in the caller's transaction. */
export async function blockedPreparation(
  client: PoolClient,
  batchId: string,
  issues: ManualIssueDto[],
): Promise<Extract<ManualPreparationResultDto, { status: 'blocked' }>> {
  if (issues.length <= 100) {
    const response = { status: 'blocked' as const, issues }
    validate('ManualPreparationResult', response)
    return response
  }
  const byReason = new Map<string, ManualIssueDto[]>()
  for (const item of issues) {
    const key = `${item.lot_id ?? ''}:${item.code}`
    const group = byReason.get(key) ?? []
    group.push(item)
    byReason.set(key, group)
  }
  const groups: Groups = []
  for (const members of byReason.values()) {
    const details = await pagesOf(client, batchId, members, (issues, next) => ({
      kind: 'details',
      issues,
      next,
    }))
    const { lot_id, code } = members[0]
    groups.push({ lot_id, code, count: members.length, details })
  }
  const issue_groups = await pagesOf(client, batchId, groups, (groups, next) => ({
    kind: 'groups',
    groups,
    next,
  }))
  return {
    status: 'blocked',
    issues: [issue('preparation_issues', `Preparation blocked by ${issues.length} issues.`)],
    issue_groups,
  }
}

/** A retained page is visible only inside the batch's actor and target context. */
export async function readPreparationIssues(pool: Pool, binding: CaptureBinding, id: string) {
  const result = await pool.query<{ page_bytes: Buffer; page_digest: Buffer }>(
    `SELECT p.page_bytes,p.page_digest FROM manual_preparation_issue_page p
     JOIN capture_batch b ON b.id=p.batch_id
     WHERE p.id=$1 AND b.actor_id=$2 AND b.target_id=$3 AND b.target_context_id=$4`,
    [id, binding.actorId, binding.targetId, binding.targetContextId],
  )
  const row = result.rows[0]
  if (!row) {
    return fail('preparation_issue_page_missing', 404)
  }
  verifyBytes(row.page_bytes, row.page_digest)
  const page = strictJson(row.page_bytes.toString('utf8'))
  validate('PreparationIssuePage', page)
  const checked = page as PreparationIssuePageDto
  if (checked.kind === 'details' && checked.issues.some((issue) => issue.run_id)) {
    return {
      ...checked,
      issues: await transaction(pool, (client) => redactRuns(client, binding, checked.issues)),
    }
  }
  return checked
}
