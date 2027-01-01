import { assert, describe, test } from 'vitest'
import { COOKIE_VALUE } from './cookies.ts'
import { ownerBinding, randomValue, stored } from './context.ts'

describe('access context', () => {
  test('the owner is bound to the server and context, not only to a user ID', () => {
    const settings = {
      issuer: 'https://a.example/o',
      clientId: 'c',
      ownerUserId: '7',
      publicOrigins: [],
    }
    const config = { actorId: 'operator', targetId: 'target', targetContextId: 'context' }
    assert.deepStrictEqual(ownerBinding(settings, config), {
      operatorId: 'operator',
      issuer: 'https://a.example/o',
      clientId: 'c',
      subject: '7',
      targetId: 'target',
      targetContextId: 'context',
    })
  })

  test('each value is new, fits a cookie, and is stored only as its hash', () => {
    const value = randomValue()
    assert.match(value, COOKIE_VALUE)
    assert.notStrictEqual(randomValue(), value)
    assert.strictEqual(
      stored('abc').toString('hex'),
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })
})
