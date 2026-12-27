import type { Pool } from 'pg'
import { applyGrantPlan, type GrantStatement } from '#/db/grant-plan.ts'

/** Provisioning by migrator only. Does not grant source/deployment enrollment or DDL.
 * Source lineage and activation are trusted T04/deployment responsibilities, not apply's.
 */
/** The grants `grantExecutor` applies for a purpose. */
export function executorGrantPlan(purpose: 'approval' | 'apply' | 'delivery'): GrantStatement[] {
  const plan: GrantStatement[] = [
    { on: 'schema', privileges: ['USAGE'], objects: ['public'] },
    {
      on: 'table',
      privileges: ['SELECT'],
      objects: [
        'operator',
        'target',
        'target_context',
        'command',
        'outbox',
        'executor_deployment',
        'executor_source',
        'executor_guard',
        'executor_approval',
        'executor_run',
        'executor_operation',
        'executor_cancel',
        'executor_recovery',
        'executor_intent',
        'executor_result',
        'executor_effect',
        'executor_verification',
      ],
    },
    {
      on: 'table',
      privileges: ['SELECT'],
      ifRelation: 'executor_attachment',
      objects: [
        'media_store_identity',
        'executor_attachment',
        'executor_attachment_recovery',
        'executor_attachment_intent',
        'executor_attachment_result',
        'executor_attachment_effect',
        'executor_attachment_verification',
        'media_approval_pin',
        'media_version',
        'media_blob',
      ],
    },
  ]
  if (purpose === 'approval') {
    plan.push({
      on: 'table',
      privileges: ['INSERT'],
      ifRelation: 'executor_attachment',
      objects: ['executor_attachment', 'executor_attachment_recovery', 'media_approval_pin'],
    })
  } else if (purpose === 'apply') {
    plan.push({
      on: 'table',
      privileges: ['INSERT'],
      ifRelation: 'executor_attachment',
      objects: [
        'executor_attachment_intent',
        'executor_attachment_result',
        'executor_attachment_effect',
        'executor_attachment_verification',
      ],
    })
  }
  plan.push({
    on: 'table',
    privileges: ['SELECT'],
    ifRelation: 'executor_supported_operation',
    objects: [
      'executor_supported_operation',
      'executor_part_transfer',
      'executor_part_identity',
      'executor_supported_recovery',
      'executor_supported_intent',
      'executor_supported_result',
      'executor_supported_effect',
      'executor_supported_assessment',
    ],
  })
  if (purpose === 'approval') {
    plan.push({
      on: 'table',
      privileges: ['INSERT'],
      ifRelation: 'executor_supported_operation',
      objects: [
        'executor_supported_operation',
        'executor_part_transfer',
        'executor_part_identity',
        'executor_supported_recovery',
      ],
    })
  }
  if (purpose === 'apply') {
    plan.push({
      on: 'table',
      privileges: ['INSERT'],
      ifRelation: 'executor_supported_operation',
      objects: [
        'executor_supported_intent',
        'executor_supported_result',
        'executor_supported_effect',
        'executor_supported_assessment',
      ],
    })
  }
  plan.push({
    on: 'table',
    privileges: ['SELECT'],
    ifRelation: 'executor_supported_conflict',
    objects: ['executor_supported_conflict'],
  })
  if (purpose === 'apply') {
    plan.push({
      on: 'table',
      privileges: ['INSERT'],
      ifRelation: 'executor_supported_conflict',
      objects: ['executor_supported_conflict'],
    })
  }
  // Fences are read by approval, recovery and apply; only the trusted operation writes them.
  plan.push({
    on: 'table',
    privileges: ['SELECT'],
    ifRelation: 'executor_effects_cutover',
    objects: [
      'executor_effects_cutover',
      'executor_effects_switch',
      'executor_run_retirement',
      'executor_target_claim',
      'executor_retained_deployment',
    ],
  })
  if (purpose === 'apply') {
    // The first writer through the gate binds the target's claim directory.
    plan.push({
      on: 'table',
      privileges: ['INSERT'],
      ifRelation: 'executor_effects_cutover',
      objects: ['executor_target_claim'],
    })
  }
  // The runner checks its profile and writer against it; only designation writes it.
  plan.push({
    on: 'table',
    privileges: ['SELECT'],
    ifRelation: 'deployment_designation',
    objects: ['deployment_designation'],
  })
  plan.push({
    on: 'table',
    privileges: ['SELECT'],
    ifRelation: 'executor_record_identity',
    objects: ['executor_record_identity'],
  })
  if (purpose === 'approval') {
    plan.push({
      on: 'table',
      privileges: ['INSERT'],
      ifRelation: 'executor_record_identity',
      objects: ['executor_record_identity'],
    })
  }
  plan.push(...recordFileGrants(purpose))
  if (purpose === 'delivery') {
    plan.push({
      on: 'table',
      privileges: ['UPDATE'],
      objects: ['outbox'],
      columns: ['delivery_attempts', 'acked_at', 'conflict_code'],
    })
    return plan
  }
  plan.push(
    { on: 'table', privileges: ['UPDATE'], objects: ['target'], columns: ['revision'] },
    { on: 'table', privileges: ['UPDATE'], objects: ['executor_run'], columns: ['id'] },
    { on: 'table', privileges: ['UPDATE'], objects: ['executor_guard'], columns: ['active_run'] },
  )
  if (purpose === 'apply') {
    plan.push({
      on: 'table',
      privileges: ['INSERT'],
      objects: ['executor_intent', 'executor_result', 'executor_effect', 'executor_verification'],
    })
  } else {
    plan.push(
      {
        on: 'table',
        privileges: ['INSERT'],
        objects: [
          'executor_guard',
          'executor_approval',
          'executor_run',
          'executor_operation',
          'executor_cancel',
          'executor_recovery',
          'command',
          'outbox',
        ],
      },
      { on: 'sequence', privileges: ['USAGE'], objects: ['executor_cancel_id_seq'] },
    )
  }
  return plan
}

/** The operator makes, stops and takes on requests; only the apply child writes files and their journal. */
function recordFileGrants(purpose: 'approval' | 'apply' | 'delivery'): GrantStatement[] {
  const ifRelation = 'executor_record_file_request'
  const request = ['executor_record_file_request']
  const journal = [
    'executor_record_file',
    'executor_record_file_intent',
    'executor_record_file_result',
    'executor_record_file_check',
  ]
  const read: GrantStatement = {
    on: 'table',
    privileges: ['SELECT'],
    objects: [...request, ...journal],
    ifRelation,
  }
  if (purpose === 'apply') {
    return [read, { on: 'table', privileges: ['INSERT'], objects: journal, ifRelation }]
  }
  if (purpose === 'delivery') {
    return [read]
  }
  return [
    read,
    { on: 'table', privileges: ['INSERT'], objects: request, ifRelation },
    {
      on: 'table',
      privileges: ['UPDATE'],
      objects: request,
      columns: ['stop_requested', 'dispatch_sequence', 'actor_id'],
      ifRelation,
    },
  ]
}

export async function grantExecutor(
  pool: Pool,
  role: string,
  purpose: 'approval' | 'apply' | 'delivery',
): Promise<void> {
  await applyGrantPlan(pool, role, executorGrantPlan(purpose))
}
