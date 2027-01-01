// Deployment reads and writes other modules make, on their own connection.
import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import * as repository from './deployments.repository.ts'
import type { Designation } from './designation.service.ts'
import { FIFTH_EFFECTS_BUILD } from './effects/effects-plan.ts'

const DESIGNATED_CONTINUITY = 'designated-inventree-1'

export function selectDesignatedDeployment(
  ...args: Parameters<typeof repository.selectDesignatedDeployment>
) {
  return repository.selectDesignatedDeployment(...args)
}

export function selectTargetDeployment(
  ...args: Parameters<typeof repository.selectTargetDeployment>
) {
  return repository.selectTargetDeployment(...args)
}

/** A designated deployment gets a fresh epoch and the designated continuity and build. */
export function insertDesignatedDeployment(client: PoolClient, designation: Designation) {
  return repository.insertDesignatedDeployment(client, designation, {
    epoch: randomUUID(),
    continuity: DESIGNATED_CONTINUITY,
    build: FIFTH_EFFECTS_BUILD,
  })
}

export function insertDeploymentDesignation(
  ...args: Parameters<typeof repository.insertDeploymentDesignation>
) {
  return repository.insertDeploymentDesignation(...args)
}

export function selectDeploymentContinuity(
  ...args: Parameters<typeof repository.selectDeploymentContinuity>
) {
  return repository.selectDeploymentContinuity(...args)
}
