import type { Pool } from 'pg'
import { applyGrantPlan, type GrantStatement } from '#/db/grant-plan.ts'

/** The API's own sign-in records. No other role reads them, and a binding is never changed. */
export function accessGrantPlan(): GrantStatement[] {
  return [
    { on: 'table', privileges: ['SELECT', 'INSERT'], objects: ['operator_identity'] },
    { on: 'table', privileges: ['SELECT', 'INSERT', 'DELETE'], objects: ['access_login'] },
    { on: 'table', privileges: ['SELECT', 'INSERT', 'DELETE'], objects: ['access_session'] },
    {
      on: 'table',
      privileges: ['UPDATE'],
      objects: ['access_session'],
      columns: [
        'last_used_at',
        'sealed_tokens',
        'token_expires_at',
        'refresh_started_at',
        'check_result',
        'check_missing',
        'check_needed',
        'check_started_at',
        'check_completed_at',
      ],
    },
  ]
}

export async function grantAccess(pool: Pool, role: string): Promise<void> {
  await applyGrantPlan(pool, role, accessGrantPlan())
}
