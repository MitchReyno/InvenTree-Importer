import type { Pool } from 'pg'
import { transaction } from '#/db/database.ts'

const INSERTS = {
  executor_approval: `INSERT INTO executor_approval(id,preparation_id,actor_id,deployment_id,target_id,context_id,
       source_id,original_key,plan_bytes,plan_digest)
     VALUES(gen_random_uuid(),gen_random_uuid(),$1,$2,$3,$4,gen_random_uuid(),gen_random_uuid(),$5,$6)`,
  manual_prepare_command: `INSERT INTO manual_prepare_command(id,batch_id,actor_id,deployment_id,target_id,context_id,
       dependency_bytes,dependency_digest,review_bytes,review_digest)
     VALUES(gen_random_uuid(),gen_random_uuid(),$1,$2,$3,$4,$5,$6,$5,$6)`,
}
type NamingTable = keyof typeof INSERTS

/** The batch tables whose rows keep a deployment from being deleted. */
export const NAMING_TABLES = Object.keys(INSERTS) as NamingTable[]

/** Inserts a row naming the deployment. What else the row names is left missing. */
export async function nameDeployment(
  pool: Pool,
  table: NamingTable,
  identity: { actor: string; target: string; context: string },
  deploymentId: string,
) {
  const { actor, target, context } = identity
  await transaction(pool, async (client) => {
    await client.query('SET LOCAL session_replication_role = replica')
    await client.query(INSERTS[table], [
      actor,
      deploymentId,
      target,
      context,
      Buffer.from('{}'),
      Buffer.alloc(32),
    ])
  })
}
