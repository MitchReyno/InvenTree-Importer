import { assert, describe, expect, test } from 'vitest'
import { useSystemClock } from '#test/support/clocks.ts'
import { readApiVersion, readCurrentUser, readRoles } from './server-identity.ts'

useSystemClock()

const binding = { targetId: 'target', contextId: 'context' }

/** Identity reads that all answer `body`. */
function reads(body: unknown, status = 200) {
  const answer = async () =>
    new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })
  return { serverVersion: answer, currentUser: answer, currentUserRoles: answer }
}

describe('server-identity', () => {
  test('the API version must be a whole positive number', async () => {
    assert.strictEqual(await readApiVersion(reads({ apiVersion: 530 }), binding), 530)
    for (const apiVersion of [undefined, '530', 0, 530.5]) {
      await expect(readApiVersion(reads({ apiVersion }), binding)).rejects.toMatchObject({
        code: 'server_identity_unreadable',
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
      [{ apiVersion: 530 }, 401],
      [{ apiVersion: 530 }, 201],
      ['<html>', 200],
      ['[]', 200],
      ['{"apiVersion":1,"apiVersion":530}', 200],
    ] as const) {
      await expect(readApiVersion(reads(body, status), binding), `${status}`).rejects.toThrow(
        'server_identity_unreadable',
      )
    }
  })
})
