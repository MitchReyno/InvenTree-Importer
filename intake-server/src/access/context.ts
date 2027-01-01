import { createHash, randomBytes } from 'node:crypto'
import type { Pool } from 'pg'
import type { DevConfig } from '#/config.ts'
import type { ServerBinding } from './identities.repository.ts'
import type { SessionKeys } from './keys.ts'
import type { IdentityProvider } from './provider.ts'
import type { SignInSettings } from './settings.ts'

/** What sign-in needs, fixed for the process. */
export interface AccessContext {
  pool: Pool
  provider: IdentityProvider
  keys: SessionKeys
  publicOrigins: readonly string[]
  /** What every session that counts was made with, whoever signed in. */
  binding: ServerBinding
}

export function serverBinding(
  settings: SignInSettings,
  config: Pick<DevConfig, 'actorId' | 'targetId' | 'targetContextId'>,
): ServerBinding {
  return {
    operatorId: config.actorId,
    issuer: settings.issuer,
    clientId: settings.clientId,
    targetId: config.targetId,
    targetContextId: config.targetContextId,
  }
}

/** 256 random bits, as a cookie or address can carry them. */
export const randomValue = () => randomBytes(32).toString('base64url')

/** What the database holds in place of a value only the browser should have. */
export const stored = (value: string) => createHash('sha256').update(value).digest()
