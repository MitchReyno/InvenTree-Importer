import { inventoryBody, responseObject } from './response.ts'
import type { TargetBinding, inventoryTransport } from '#/inventory/transport.ts'
import { IntakeError } from '#/errors/intake-error.ts'
import type { InventreeVersion } from '@invimport/contracts'

/** The identity reads designation and the runner make; nothing here can write. */
type IdentityReads = Pick<
  ReturnType<typeof inventoryTransport>,
  'serverVersion' | 'currentUser' | 'currentUserRoles'
>

export interface InventoryUser {
  /** The user's primary key, as decimal text. */
  userId: string
  username: string
}

/** Ruleset name to the permissions it grants, as `GET /api/user/me/roles/` reports them. */
export type RoleMap = ReadonlyMap<string, ReadonlySet<string>>

/** InvenTree's username rule (`Role.username` in the API schema). */
const USERNAME = /^[A-Za-z0-9_.@+-]{1,150}$/
const MAX_PK = 9223372036854775807n

export class IdentityReadError extends IntakeError {
  readonly code = 'server_identity_unreadable'
  /** InvenTree refuses a token it doesn't know on every path, the API root included. */
  readonly tokenRefused: boolean

  constructor(status?: number) {
    super('server_identity_unreadable')
    this.tokenRefused = status === 401
  }
}

async function okObject(response: Response) {
  const body = await inventoryBody(response)
  if (response.status !== 200) {
    throw new IdentityReadError(response.status)
  }
  try {
    return responseObject(body)
  } catch {
    throw new IdentityReadError()
  }
}

/** The API version and release the API root reports. */
export async function readServerVersion(
  reads: Pick<IdentityReads, 'serverVersion'>,
  binding: TargetBinding,
): Promise<InventreeVersion> {
  const { apiVersion, version } = await okObject(await reads.serverVersion(binding))
  if (typeof apiVersion !== 'number' || !Number.isSafeInteger(apiVersion) || apiVersion < 1) {
    throw new IdentityReadError()
  }
  if (typeof version !== 'string' || version === '') {
    throw new IdentityReadError()
  }
  return { apiVersion, version }
}

export async function readCurrentUser(
  reads: Pick<IdentityReads, 'currentUser'>,
  binding: TargetBinding,
): Promise<InventoryUser> {
  const user = await okObject(await reads.currentUser(binding))
  const pk = user.pk
  const validPk = typeof pk === 'number' && Number.isSafeInteger(pk) && pk >= 1
  if (!validPk || BigInt(pk) > MAX_PK) {
    throw new IdentityReadError()
  }
  if (typeof user.username !== 'string' || !USERNAME.test(user.username)) {
    throw new IdentityReadError()
  }
  return { userId: String(pk), username: user.username }
}

/** A ruleset with no permissions may be reported as null; it then grants nothing. */
export async function readRoles(
  reads: Pick<IdentityReads, 'currentUserRoles'>,
  binding: TargetBinding,
): Promise<RoleMap> {
  const reply = await okObject(await reads.currentUserRoles(binding))
  const roles = reply.roles
  if (!roles || typeof roles !== 'object' || Array.isArray(roles)) {
    throw new IdentityReadError()
  }
  const map = new Map<string, Set<string>>()
  for (const [ruleset, permissions] of Object.entries(roles)) {
    if (permissions === null) {
      map.set(ruleset, new Set())
      continue
    }
    const valid =
      Array.isArray(permissions) && permissions.every((entry) => typeof entry === 'string')
    if (!valid) {
      throw new IdentityReadError()
    }
    map.set(ruleset, new Set(permissions as string[]))
  }
  return map
}
