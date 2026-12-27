import { describe, expect, it } from 'vitest'
import { serverQueryKey, serverScopeIdentity, type ServerScope } from './scope'

const SCOPE: ServerScope = {
  origin: 'http://127.0.0.1:4310',
  actorId: 'actor',
  targetId: 'target',
  targetContextId: 'context',
}

describe('scope', () => {
  it('starts every key with the server, actor and target it was read for', () => {
    expect(serverQueryKey(SCOPE, 'batch', 'records')).toEqual([
      'intake',
      'http://127.0.0.1:4310',
      'actor',
      'target',
      'context',
      'batch',
      'records',
    ])
  })

  it.each<Partial<ServerScope>>([
    { origin: 'http://127.0.0.1:4311' },
    { actorId: 'other' },
    { targetId: 'other' },
    { targetContextId: 'other' },
  ])('is another scope with %o', (change) => {
    expect(serverScopeIdentity({ ...SCOPE, ...change })).not.toBe(serverScopeIdentity(SCOPE))
  })

  it('is the same scope whichever database history it holds', () => {
    expect(serverScopeIdentity({ ...SCOPE, historyId: 'h' })).toBe(serverScopeIdentity(SCOPE))
  })
})
