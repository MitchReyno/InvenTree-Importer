import type { Pool } from 'pg'
import { applyGrantPlan, type GrantStatement } from '#/db/grant-plan.ts'
import { projectionGrantPlan } from '#/operations/grants.ts'
import { executorGrantPlan } from '#/execution/grants.ts'

const MANUAL_TABLES = [
  'manual_review',
  'manual_prepare_command',
  'manual_read_intent',
  'manual_read_result',
  'manual_preparation',
  'manual_preparation_review',
  'manual_preparation_lot',
  'manual_prepare_outcome',
  'manual_approval',
  'manual_run',
  'manual_dispatch',
]

/** The grants `grantManual` applies for a purpose, the executor's and projection's included. */
export function manualGrantPlan(purpose: 'api' | 'runner' | 'apply'): GrantStatement[] {
  const api = purpose === 'api'

  const both = (objects: string[], ifRelation: string): GrantStatement[] => [
    { on: 'table', privileges: ['SELECT'], objects, ifRelation },
    ...(api ? [{ on: 'table' as const, privileges: ['INSERT'], objects, ifRelation }] : []),
  ]

  const plan: GrantStatement[] = [
    { on: 'table', privileges: ['SELECT'], objects: MANUAL_TABLES },
    {
      on: 'table',
      privileges: ['SELECT'],
      objects: ['manual_preparation_media', 'media_evidence'],
      ifRelation: 'manual_preparation_media',
    },
    ...(api
      ? [
          {
            on: 'table' as const,
            privileges: ['INSERT'],
            objects: ['manual_preparation_media'],
            ifRelation: 'manual_preparation_media',
          },
        ]
      : []),
    ...both(
      ['manual_transfer_read_intent', 'manual_transfer_read_result'],
      'manual_transfer_read_intent',
    ),
    ...both(
      ['manual_list_read_intent', 'manual_list_read_result', 'manual_match_validation'],
      'manual_match_validation',
    ),
    ...(api
      ? [
          {
            on: 'table' as const,
            privileges: ['SELECT', 'INSERT'],
            objects: ['manual_preparation_issue_page'],
            ifRelation: 'manual_preparation_issue_page',
          },
        ]
      : []),
    ...both(['manual_match_finding_page'], 'manual_match_finding_page'),
    ...both(['manual_preparation_record_basis'], 'manual_preparation_record_basis'),
    ...both(['manual_order_reading'], 'manual_order_reading'),
    ...both(['manual_preparation_archive'], 'manual_preparation_archive'),
    ...both(['manual_hand_record'], 'manual_hand_record'),
  ]
  if (api) {
    plan.push(
      { on: 'table', privileges: ['SELECT'], objects: ['media_batch'], ifRelation: 'media_batch' },
      ...executorGrantPlan('approval'),
      { on: 'table', privileges: ['INSERT'], objects: MANUAL_TABLES },
      { on: 'sequence', privileges: ['USAGE'], objects: ['manual_dispatch_sequence_seq'] },
    )
  } else if (purpose === 'apply') {
    plan.push(...executorGrantPlan('apply'))
  } else {
    const files = {
      on: 'table' as const,
      objects: ['executor_record_file_request'],
      ifRelation: 'executor_record_file_request',
    }
    plan.push(
      ...executorGrantPlan('delivery'),
      ...projectionGrantPlan(),
      {
        on: 'table',
        privileges: ['UPDATE'],
        objects: ['manual_dispatch'],
        columns: ['state', 'safe_code'],
      },
      // The runner asks for a settled round's files, then takes up and ends each request.
      { ...files, privileges: ['INSERT'] },
      {
        ...files,
        privileges: ['UPDATE'],
        columns: ['dispatch_sequence', 'state', 'end_code', 'ended_at', 'wait_code'],
      },
    )
  }
  return plan
}

/** Trusted provisioning only. API may approve, the runner may dispatch, apply may only journal. */
export async function grantManual(pool: Pool, role: string, purpose: 'api' | 'runner' | 'apply') {
  await applyGrantPlan(pool, role, manualGrantPlan(purpose))
}

/** Reapplies an Apply runner's grants, so its logins can use tables a later migration adds. */
export async function refreshApplyGrants(
  pool: Pool,
  config: { runnerDatabaseUrl: string; applyDatabaseUrl: string },
): Promise<void> {
  await grantManual(pool, new URL(config.runnerDatabaseUrl).username, 'runner')
  await grantManual(pool, new URL(config.applyDatabaseUrl).username, 'apply')
}
