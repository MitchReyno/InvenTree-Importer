import { realpath } from 'node:fs/promises'
import { eq } from 'drizzle-orm'
import type { Pool } from 'pg'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'
import { boundClaimRoot, earlierDeployment, lockTarget } from './cutover-policy.ts'
import { ExternalGate } from './ownership.ts'
import { effectsCutovers } from './schema.ts'
import { executorTransaction } from './transaction.ts'

/**
 * The trusted step before a switch on a target whose earlier writer never registered its claim
 * location, as a binary older than that registration leaves it. The runner named is the earlier
 * deployment's own, from its retained configuration, and its gate must hold that deployment's
 * activation; the gate then becomes the target's claim location, where the switch checks the host
 * claim. It reads the activation and never writes it.
 */
export async function bindEarlierClaimLocation(
  pool: Pool,
  input: { cutoverId: string; runner: { deploymentId: string; gateRoot: string } },
) {
  return executorTransaction(pool, async (client) => {
    const cutover = (
      await executeDatabaseQuery(
        queryDatabase(client)
          .select()
          .from(effectsCutovers)
          .where(eq(effectsCutovers.id, input.cutoverId)),
      )
    )[0]
    if (!cutover) {
      throw new Error('cutover_missing')
    }
    await lockTarget(client, cutover.targetId)
    const deployment = await earlierDeployment(client, cutover.targetId, cutover.build)
    if (!deployment) {
      throw new Error('earlier_deployment_missing')
    }
    if (input.runner.deploymentId !== deployment.id) {
      throw new Error('earlier_runner_configuration_mismatch')
    }
    const activation = await new ExternalGate(input.runner.gateRoot).activation()
    const ownActivation =
      activation.deploymentId === deployment.id &&
      activation.epoch === deployment.epoch &&
      activation.targetId === deployment.targetId &&
      activation.contextId === deployment.contextId &&
      activation.origin === deployment.origin &&
      activation.continuity === deployment.continuity &&
      activation.build === deployment.build &&
      activation.capability === deployment.capability
    if (!ownActivation) {
      throw new Error('earlier_gate_activation_mismatch')
    }
    const claimRoot = await realpath(input.runner.gateRoot)
    await client.query(
      `INSERT INTO executor_target_claim(target_id,claim_root) VALUES($1,$2)
       ON CONFLICT (target_id) DO NOTHING`,
      [cutover.targetId, claimRoot],
    )
    if ((await boundClaimRoot(client, cutover.targetId)) !== claimRoot) {
      throw new Error('writer_claim_location_mismatch')
    }
    return { claimRoot }
  })
}
