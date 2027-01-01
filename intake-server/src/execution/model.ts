import type { EffectsPlan } from './effects/effects-plan.ts'
// Records the executor's services and repositories share.

export interface Reservation {
  approvalId: string
  preparationId: string
  runId: string
  commandId: string
  actorId: string
  bytes: Buffer
  digest: Buffer
}

export interface RunAuthority {
  runId: string
  approvalId: string
  commandId: string
  actorId: string
  plan: EffectsPlan
  planDigest: string
}

export interface OriginalSource {
  targetId: string
  sourceId: string
  originalSourceKey: string
}

/** What a deployment's row and its gate's activation both bind. */
export interface Deployment {
  deploymentId: string
  epoch: string
  targetId: string
  contextId: string
  origin: string
  continuity: string
  build: string
  capability: string
}

export interface Designation {
  deploymentId: string
  targetId: string
  contextId: string
  origin: string
  capability: string
  kind: string
  label: string
  writerUsername: string
  writerUserId: string
  apiVersion: number
}
