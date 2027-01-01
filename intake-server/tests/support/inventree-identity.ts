export const IDENTITY_WRITER = 'inv-synthetic0writer0aaaa-20261211'
/** The writer's token as reissued: the same user. */
export const IDENTITY_REISSUED = 'inv-synthetic0writer0bbbb-20261211'
export const IDENTITY_READER = 'inv-synthetic0reader0aaaa-20261211'

const USERS: Readonly<Record<string, { pk: number; username: string }>> = {
  [IDENTITY_WRITER]: { pk: 3, username: 'intake-writer' },
  [IDENTITY_REISSUED]: { pk: 3, username: 'intake-writer' },
  [IDENTITY_READER]: { pk: 2, username: 'intake-reader' },
}
const CHANGE = ['view', 'add', 'change']
const ROLES = {
  admin: ['view'],
  part_category: CHANGE,
  part: CHANGE,
  stock_location: CHANGE,
  stock: CHANGE,
  purchase_order: CHANGE,
  build: null,
}

/**
 * The identity reads designation makes, as recorded (`inventree-1.7.8/api_root.json`,
 * `user_me_writer.json`, `user_me_reader.json`, `user_me_roles_writer.json`, and 401 "Invalid
 * token." for any other token, `inventree-1.5.0/sequence_invalid_token.json`), noting each request.
 */
export function inventreeIdentity() {
  const calls: string[] = []
  const send: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    const token = new Headers(init?.headers).get('authorization')?.replace(/^Token /, '') ?? ''
    const user = USERS[token]
    calls.push(`${init?.method} ${url.pathname}`)
    const json = (value: unknown) =>
      new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } })
    if (!user) {
      return new Response('{"detail":"Invalid token."}', { status: 401 })
    }
    if (url.pathname === '/api/') {
      return json({ server: 'InvenTree', version: '1.7.8', apiVersion: 570 })
    }
    if (url.pathname === '/api/user/me/') {
      return json({ ...user, is_staff: false })
    }
    if (url.pathname === '/api/user/me/roles/') {
      return json({ user: user.pk, username: user.username, roles: ROLES })
    }
    return new Response('{}', { status: 404 })
  }
  return { calls, send }
}
