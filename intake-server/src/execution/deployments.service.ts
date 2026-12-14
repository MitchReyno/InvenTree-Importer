// Deployment reads and writes other modules make, on their own connection.
export type { DeploymentRow } from './deployments.repository.ts'
import * as repository from './deployments.repository.ts'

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

export function insertDesignatedDeployment(
  ...args: Parameters<typeof repository.insertDesignatedDeployment>
) {
  return repository.insertDesignatedDeployment(...args)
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

export function insertStageDeployment(
  ...args: Parameters<typeof repository.insertStageDeployment>
) {
  return repository.insertStageDeployment(...args)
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
