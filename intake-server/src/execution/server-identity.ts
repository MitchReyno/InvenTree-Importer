import { inventoryBody, responseObject } from './response.ts'
import type { TargetBinding, inventoryTransport } from '#/inventory/transport.ts'
import { IntakeError } from '#/errors/intake-error.ts'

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

  constructor() {
    super('server_identity_unreadable')
  }
}

async function okObject(response: Response) {
  const body = await inventoryBody(response)
  if (response.status !== 200) {
    throw new IdentityReadError()
  }
  try {
    return responseObject(body)
  } catch {
    throw new IdentityReadError()
  }
}

/** The `apiVersion` the API root reports. */
export async function readApiVersion(reads: IdentityReads, binding: TargetBinding) {
  const root = await okObject(await reads.serverVersion(binding))
  const version = root.apiVersion
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1) {
    throw new IdentityReadError()
  }
  return version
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
