// The readiness route's target check, on the route's pool.
import * as repository from './targets.repository.ts'

export function readTargetAuthority(...args: Parameters<typeof repository.readTargetAuthority>) {
  return repository.readTargetAuthority(...args)
}
