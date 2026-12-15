import type { PoolClient } from 'pg'

import type { ManualIssueDto } from '@invimport/contracts'

import { selectReadableRuns } from '#/execution/runs.service.ts'

import type { ManualConfig } from './authority.service.ts'

/**
 * The runs among these that the operator may read: approved by their actor under the current
 * target context, as the run read requires. History finds runs across the whole target, so an
 * issue names a run only when it is one of these.
 */
export async function readableRunIds(
  client: PoolClient,
  config: Pick<ManualConfig, 'actorId' | 'targetContextId'>,
  runIds: readonly string[],
): Promise<Set<string>> {
  if (!runIds.length) {
    return new Set()
  }
  const rows = await selectReadableRuns(client, config, runIds)
  return new Set(rows.map((row) => row.id))
}

/** The issues with every run the operator may not read left out; each still blocks. */
export async function redactRuns(
  client: PoolClient,
  config: Pick<ManualConfig, 'actorId' | 'targetContextId'>,
  issues: readonly ManualIssueDto[],
): Promise<ManualIssueDto[]> {
  const named = issues.flatMap((value) => (value.run_id ? [value.run_id] : []))
  const readable = await readableRunIds(client, config, named)
  return issues.map((value) =>
    value.run_id && !readable.has(value.run_id) ? { ...value, run_id: null } : value,
  )
}
