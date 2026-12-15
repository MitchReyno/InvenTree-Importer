// Deployment reads and writes other modules make, on their own connection.

import { randomUUID } from 'node:crypto'

import type { PoolClient } from 'pg'

import * as repository from './deployments.repository.ts'
import type { DeploymentRow } from './deployments.repository.ts'
import type { Designation } from './designation.service.ts'
import {
  DESIGNATED_EFFECTS_BUILD,
  STAGE_EFFECTS_BUILD,
  STAGE_EFFECTS_CAPABILITY,
} from './effects/effects-plan.ts'

export type { DeploymentRow } from './deployments.repository.ts'

const DESIGNATED_CONTINUITY = 'designated-inventree-1'

export function selectDesignatedDeployment(
  ...args: Parameters<typeof repository.selectDesignatedDeployment>
) {
  return repository.selectDesignatedDeployment(...args)
}

export function selectRetainedRunnerTarget(
  ...args: Parameters<typeof repository.selectRetainedRunnerTarget>
) {
  return repository.selectRetainedRunnerTarget(...args)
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
    build: DESIGNATED_EFFECTS_BUILD,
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

export function selectEarlierDeployment(
  ...args: Parameters<typeof repository.selectEarlierDeployment>
) {
  return repository.selectEarlierDeployment(...args)
}

export function selectRecordedDeployment(
  ...args: Parameters<typeof repository.selectRecordedDeployment>
) {
  return repository.selectRecordedDeployment(...args)
}

/** A stage deployment keeps the earlier deployment's continuity and takes the stage build. */
export function insertStageDeployment(
  client: PoolClient,
  deployment: DeploymentRow,
  stage: { id: string; epoch: string; origin: string },
) {
  return repository.insertStageDeployment(client, deployment, stage, {
    build: STAGE_EFFECTS_BUILD,
    capability: STAGE_EFFECTS_CAPABILITY,
  })
}

export function selectRetainedConfigDeployment(
  ...args: Parameters<typeof repository.selectRetainedConfigDeployment>
) {
  return repository.selectRetainedConfigDeployment(...args)
}

export function selectDeploymentBuild(
  ...args: Parameters<typeof repository.selectDeploymentBuild>
) {
  return repository.selectDeploymentBuild(...args)
}

export function selectSameOriginListener(
  ...args: Parameters<typeof repository.selectSameOriginListener>
) {
  return repository.selectSameOriginListener(...args)
}
