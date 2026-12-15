import type { Pool } from 'pg'

import { applyGrantPlan, type GrantStatement } from '#/db/grant-plan.ts'

/** The grants `grantProjection` applies. */
export function projectionGrantPlan(): GrantStatement[] {
  return [
    { on: 'schema', privileges: ['USAGE'], objects: ['public'] },
    {
      on: 'table',
      privileges: ['SELECT'],
      objects: ['operator', 'target', 'target_context', 'ui_stream', 'ui_event'],
    },
    { on: 'table', privileges: ['INSERT'], objects: ['ui_event'] },
    { on: 'table', privileges: ['UPDATE'], objects: ['ui_stream'], columns: ['head'] },
  ]
}

/** Retained projection publication without command, outbox or approval authority. */
export async function grantProjection(pool: Pool, role: string): Promise<void> {
  await applyGrantPlan(pool, role, projectionGrantPlan())
}

/** Provisioning only. Runtime cannot create schema, change identity or rewrite retained authority. */
export async function grantFoundation(pool: Pool, role: string): Promise<void> {
  if (!/^intake_[a-z0-9_]{1,55}$/.test(role)) {
    throw new Error('invalid_runtime_role')
  }
  await pool.query(`GRANT USAGE ON SCHEMA public TO ${role};
    GRANT SELECT ON schema_migration,history_identity,operator,target,target_context,command,outbox,idempotency_record,ui_stream,ui_event TO ${role};
    -- Every API start reads the actor's drain fence, whatever else the role is granted.
    GRANT SELECT ON agent_vm_drain_fence TO ${role};
    GRANT INSERT ON command,outbox,idempotency_record,ui_stream,ui_event TO ${role};
    GRANT UPDATE ON outbox TO ${role};
    GRANT UPDATE(head) ON ui_stream TO ${role};`)
}
