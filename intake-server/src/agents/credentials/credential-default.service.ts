import type { Pool, PoolClient } from 'pg'
import { transaction } from '#/db/database.ts'
import {
  insertObservedDefault,
  lockObservedDefault,
  replaceCredentialOwner,
  replaceObservedDefault,
  type CredentialKind,
} from './credential-holds.repository.ts'
import type { DefaultFact } from '#/agents/shared-vm/credentials/credential-versions.ts'

/**
 * Records the guest default a reply reported. Generations compare only inside an epoch; across
 * epochs the later request wins. The stored request order never goes down.
 */
export async function observeDefault(
  pool: Pool,
  kind: CredentialKind,
  fact: DefaultFact,
  order: bigint,
) {
  await transaction(pool, async (client) => {
    if (await insertObservedDefault(client, kind, fact, order)) {
      return
    }
    const stored = await lockObservedDefault(client, kind)
    if (!stored) {
      throw new Error('observed_default_missing')
    }
    const storedOrder = BigInt(stored.request_order)
    const generation = BigInt(fact.generation)
    const storedGeneration = BigInt(stored.generation)
    const newer =
      fact.epoch === stored.epoch
        ? generation > storedGeneration || (generation === storedGeneration && order > storedOrder)
        : order > storedOrder
    if (newer) {
      await replaceObservedDefault(client, kind, fact, order > storedOrder ? order : storedOrder)
    }
  })
}

/** For a restore: the restored database owns none of the versions its source created. */
export async function renewCredentialOwner(client: PoolClient) {
  await replaceCredentialOwner(client)
}
