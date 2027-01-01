import type { Pool } from 'pg'

/**
 * One GRANT a provisioning step applies, as data, so the same list both grants a role and tells a
 * preflight what the role must hold. A statement guarded by `ifRelation` applies only once a
 * migration has created that relation.
 */
export interface GrantStatement {
  on: 'schema' | 'table' | 'sequence'
  privileges: readonly string[]
  objects: readonly string[]
  /** Column privileges; absent for the whole table. */
  columns?: readonly string[]
  ifRelation?: string
}

/** One privilege a role must hold, expanded from a plan. */
export interface RequiredPrivilege {
  on: GrantStatement['on']
  object: string
  column: string | null
  privilege: string
  ifRelation: string | null
}

/** How provisioning names a runtime role; it grants no other. */
export const RUNTIME_ROLE = /^intake_[a-z0-9_]{1,55}$/

function statementSql(statement: GrantStatement, role: string) {
  const privileges = statement.privileges.join(', ')
  const columns = statement.columns ? `(${statement.columns.join(',')})` : ''
  const kind = statement.on === 'table' ? '' : `${statement.on.toUpperCase()} `
  return `GRANT ${privileges}${columns} ON ${kind}${statement.objects.join(',')} TO ${role}`
}

/** Grants the plan to a provisioned runtime role, skipping statements for relations not yet created. */
export async function applyGrantPlan(
  pool: Pool,
  role: string,
  plan: readonly GrantStatement[],
): Promise<void> {
  if (!RUNTIME_ROLE.test(role)) {
    throw new Error('invalid_runtime_role')
  }
  for (const statement of plan) {
    if (statement.ifRelation) {
      const exists = await pool.query('SELECT to_regclass($1) AS relation', [
        `public.${statement.ifRelation}`,
      ])
      if (!exists.rows[0].relation) {
        continue
      }
    }
    await pool.query(statementSql(statement, role))
  }
}

/** Every privilege the plan grants, one per object, column and privilege. */
export function requiredPrivileges(plan: readonly GrantStatement[]): RequiredPrivilege[] {
  return plan.flatMap((statement) =>
    statement.objects.flatMap((object) =>
      statement.privileges.flatMap((privilege) =>
        (statement.columns ?? [null]).map((column) => ({
          on: statement.on,
          object,
          column,
          privilege,
          ifRelation: statement.ifRelation ?? null,
        })),
      ),
    ),
  )
}
