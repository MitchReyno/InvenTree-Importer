import { providerRoute, type LaneRoute } from '#/agents/shared-vm/lane-binding.ts'
import { rename, writeFile } from 'node:fs/promises'
import type { SessionInputDto } from '@invimport/contracts'
import { vmToolProfile } from '#/processing/sessions/session-policy.ts'
import { MAX_PROTECTED_HOSTS, protectedEntry } from '#/agents/shared-vm/protected-hosts.ts'

/** Mounted read-write for the supervisor and read-only for the turn's egress proxy. */
export const TURN_POLICY_PATH = '/run/policy/policy.json'

/** The egress proxy ignores a larger file, so a larger policy is refused before it is written. */
export const MAX_TURN_POLICY_BYTES = 16384

/** What the guest egress proxy allows for one tool turn; version 2 of its file format. */
export interface TurnPolicy {
  version: 2
  route: LaneRoute
  public_pages: boolean
  protected_hosts: string[]
}

function validProtectedHosts(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_PROTECTED_HOSTS &&
    value.every((entry) => protectedEntry(entry))
  )
}

/**
 * The policy for a tool turn from its sealed manifest and the coordinator's protected hosts.
 * Public pages need both a profile with web access and a sealed setting that turns them on;
 * an attempt sealed without web settings runs with them off.
 */
export function turnPolicy(manifest: SessionInputDto, protectedHosts: unknown): TurnPolicy {
  if (!validProtectedHosts(protectedHosts)) {
    throw new Error('invalid_turn')
  }
  const webProfile = vmToolProfile(manifest.profile_id)
  const policy: TurnPolicy = {
    version: 2,
    route: manifest.agent
      ? providerRoute(manifest.agent.provider, manifest.agent.authentication)
      : 'none',
    public_pages: webProfile && manifest.web?.public_pages === true,
    protected_hosts: protectedHosts,
  }
  if (Buffer.byteLength(JSON.stringify(policy)) > MAX_TURN_POLICY_BYTES) {
    throw new Error('invalid_turn')
  }
  return policy
}

/** Replaces the policy in one rename, so the egress never reads a partial file. */
export async function writeTurnPolicy(path: string, policy: TurnPolicy) {
  const temporary = path + '.tmp'
  await writeFile(temporary, JSON.stringify(policy), { mode: 0o600 })
  await rename(temporary, path)
}
