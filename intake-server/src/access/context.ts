import { createHash, randomBytes } from 'node:crypto'
import type { Pool } from 'pg'
import type { DevConfig } from '#/config.ts'
import type { IdentityBinding } from './identities.repository.ts'
import type { SessionKeys } from './keys.ts'
import type { IdentityProvider } from './provider.ts'
import type { SignInSettings } from './settings.ts'

/** What sign-in needs, fixed for the process. */
export interface AccessContext {
  pool: Pool
  provider: IdentityProvider
  keys: SessionKeys
  publicOrigins: readonly string[]
  /** The only identity that may sign in, and whose sessions count. */
  owner: IdentityBinding
}

export function ownerBinding(
  settings: SignInSettings,
  config: Pick<DevConfig, 'actorId' | 'targetId' | 'targetContextId'>,
): IdentityBinding {
  return {
    operatorId: config.actorId,
    issuer: settings.issuer,
    clientId: settings.clientId,
    subject: settings.ownerUserId,
    targetId: config.targetId,
    targetContextId: config.targetContextId,
  }
}

/** 256 random bits, as a cookie or address can carry them. */
export const randomValue = () => randomBytes(32).toString('base64url')

/** What the database holds in place of a value only the browser should have. */
export const stored = (value: string) => createHash('sha256').update(value).digest()
