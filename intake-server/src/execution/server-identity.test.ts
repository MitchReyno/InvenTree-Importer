import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { readCurrentUser, readRoles, readServerVersion } from './server-identity.ts'

useSystemClock()

const binding = { targetId: 'target', contextId: 'context' }

/** Identity reads that all answer `body`. */
function reads(body: unknown, status = 200) {
  const answer = async () =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
  return { serverVersion: answer, currentUser: answer, currentUserRoles: answer }
}

describe('server-identity', () => {
  test('a server names its API version as a whole positive number, and its release as text', async () => {
    const root = { apiVersion: 570, version: '1.7.8' }
    assert.deepEqual(
      await readServerVersion(reads({ ...root, server: 'InvenTree' }), binding),
      root,
    )
    for (const change of [
      { apiVersion: undefined },
      { apiVersion: '570' },
      { apiVersion: 0 },
      { apiVersion: 570.5 },
      { version: undefined },
      { version: null },
      { version: 1.7 },
      { version: '' },
    ]) {
      await expect(
        readServerVersion(reads({ ...root, ...change }), binding),
        JSON.stringify(change),
      ).rejects.toMatchObject({ code: 'server_identity_unreadable', tokenRefused: false })
    }
  })

  test('only a 401 says the token was refused', async () => {
    for (const [status, tokenRefused] of [
      [401, true],
      [403, false],
      [500, false],
    ] as const) {
      await expect(readServerVersion(reads({}, status), binding)).rejects.toMatchObject({
        tokenRefused,
      })
    }
  })

  test("a user is its PK as text and a name InvenTree's rule allows", async () => {
    const user = (value: object) => readCurrentUser(reads(value), binding)

    assert.deepEqual(await user({ pk: 7, username: 'a.b@c+d-e_1', email: 'x' }), {
      userId: '7',
      username: 'a.b@c+d-e_1',
    })
    for (const value of [
      { pk: 0, username: 'a' },
      { pk: '7', username: 'a' },
      { pk: 7.5, username: 'a' },
      { pk: 7, username: '' },
      { pk: 7, username: 'a b' },
      { pk: 7, username: 'a'.repeat(151) },
      { pk: 7 },
    ]) {
      await expect(user(value), JSON.stringify(value)).rejects.toThrow('server_identity_unreadable')
    }
  })

  test('a ruleset reported as null grants nothing', async () => {
    const roles = await readRoles(reads({ roles: { part: ['view', 'add'], stock: null } }), binding)

    assert.deepEqual([...roles.get('part')!], ['view', 'add'])
    assert.strictEqual(roles.get('stock')!.size, 0)
    assert.isFalse(roles.has('build'))
  })

  test('roles of any other shape are unreadable', async () => {
    for (const roles of [undefined, null, [], { part: 'view' }, { part: [1] }]) {
      await expect(readRoles(reads({ roles }), binding), JSON.stringify(roles)).rejects.toThrow(
        'server_identity_unreadable',
      )
    }
  })

  test('a refusal or a reply that is not one JSON object is unreadable', async () => {
    for (const [body, status] of [
      [{ apiVersion: 530, version: '1.5.0' }, 401],
      [{ apiVersion: 530, version: '1.5.0' }, 201],
      ['<html>', 200],
      ['[]', 200],
      ['{"version":"1.5.0","apiVersion":1,"apiVersion":530}', 200],
    ] as const) {
      await expect(readServerVersion(reads(body, status), binding), `${status}`).rejects.toThrow(
        'server_identity_unreadable',
      )
    }
  })
})
