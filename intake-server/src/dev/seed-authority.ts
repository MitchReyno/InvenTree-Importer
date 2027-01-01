import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { transaction } from '#/db/database.ts'
import { insertOperator, insertTarget, insertTargetContext } from '#/db/targets.repository.ts'

const FIRST_GENERATION = 1
const DIGEST_BYTES = 32

export interface AuthorityOptions {
  profile?: 'protected-read-only' | 'owned-disposable' | 'designated-inventree'
  contextHash?: Buffer
}

/** A new operator, and a target on its first context, as a database with neither starts. */
export async function seedAuthority(
  pool: Pool,
  { profile = 'owned-disposable', contextHash = Buffer.alloc(DIGEST_BYTES) }: AuthorityOptions = {},
) {
  const actor = randomUUID()
  const target = randomUUID()
  const context = randomUUID()
  await transaction(pool, async (client) => {
    await insertOperator(client, {
      id: actor,
      identityKind: 'development',
      subjectKey: `fixture-${actor}`,
    })
    await insertTarget(client, { id: target, contextId: context, profile })
    await insertTargetContext(client, {
      id: context,
      targetId: target,
      generation: FIRST_GENERATION,
      digest: contextHash,
    })
  })
  return { actor, target, context }
}
