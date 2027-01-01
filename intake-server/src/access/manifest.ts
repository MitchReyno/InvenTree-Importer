import type { RoleMap } from '#/execution/server-identity.ts'

/** A ruleset and one permission on it, as InvenTree names them. */
export type Role = readonly [ruleset: string, permission: string]

/** Raise when either list changes, so a check made for the old list no longer counts. */
const MANIFEST_VERSION = 2

/** What reading the inventory takes, in any mode. */
const READ_ROLES: readonly Role[] = [
  ['part', 'view'],
  ['part_category', 'view'],
  ['stock', 'view'],
  ['stock_location', 'view'],
  ['purchase_order', 'view'],
]

/** What writing an approved import takes. Designation holds the writer to the same list. */
export const WRITE_ROLES: readonly Role[] = [
  ['part', 'add'],
  ['part', 'change'],
  ['stock', 'add'],
  ['stock', 'change'],
  ['stock_location', 'add'],
  ['stock_location', 'change'],
  ['purchase_order', 'add'],
  ['purchase_order', 'change'],
  ['part_category', 'view'],
  ['part_category', 'add'],
]

/** Everything the running release needs of its user, and a name for that set. */
export function neededRoles(approvalsCanWrite: boolean) {
  return approvalsCanWrite
    ? {
        set: `${MANIFEST_VERSION}:write`,
        roles: [...READ_ROLES, ...WRITE_ROLES.filter(([, permission]) => permission !== 'view')],
      }
    : { set: `${MANIFEST_VERSION}:read`, roles: READ_ROLES }
}

/** The needed roles the user doesn't hold, such as `stock.change`. */
export function missingRoles(held: RoleMap, needed: readonly Role[]) {
  return needed
    .filter(([ruleset, permission]) => !held.get(ruleset)?.has(permission))
    .map(([ruleset, permission]) => `${ruleset}.${permission}`)
}
