import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { PoolClient } from 'pg'
import { canonical } from '@invimport/contracts/json'
import { insertDeployment } from '#/execution/deployments.service.ts'
import type { Deployment } from '#/execution/model.ts'
import { durableExclusive } from '#/execution/ownership.service.ts'
import type { TargetProfile } from '#/inventory/transport.ts'
import { FAKE_WRITER_TOKEN } from './fake-tokens.ts'

const OWNED_CONTINUITY = 'manual-owned-fake-1'

export type OwnedDeployment = Deployment & {
  capability: NonNullable<TargetProfile['effectsCapability']>
}

/** Adds a deployment that writes to a mock InvenTree, and returns what its gate must match. */
export async function insertOwnedDeployment(
  client: PoolClient,
  deployment: Pick<OwnedDeployment, 'targetId' | 'contextId' | 'origin' | 'build' | 'capability'>,
): Promise<OwnedDeployment> {
  const inserted = {
    ...deployment,
    deploymentId: randomUUID(),
    epoch: randomUUID(),
    continuity: OWNED_CONTINUITY,
  }
  await insertDeployment(client, inserted)
  return inserted
}

/** Makes the deployment's private gate, which must not exist yet, and lets its runner write. */
export async function activateOwnedDeployment(gateRoot: string, deployment: Deployment) {
  await mkdir(gateRoot, { mode: 0o700 })
  await mkdir(join(gateRoot, 'witnesses'), { mode: 0o700 })
  await durableExclusive(
    join(gateRoot, 'activation.json'),
    canonical({ enabled: true, ...deployment }),
  )
}

/** What the deployment's runner sends to, holding the mock's writer token. */
export function ownedProfile(deployment: OwnedDeployment): TargetProfile {
  return {
    kind: 'owned-disposable',
    targetId: deployment.targetId,
    contextId: deployment.contextId,
    origin: deployment.origin,
    protectedOrigins: ['https://protected.invalid'],
    credential: FAKE_WRITER_TOKEN,
    effectsCapability: deployment.capability,
  }
}
