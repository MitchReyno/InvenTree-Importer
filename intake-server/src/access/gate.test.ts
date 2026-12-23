import { randomBytes } from 'node:crypto'
import { assert, describe, test } from 'vitest'
import { gateDecision, START_ROUTE, type GateRequest } from './gate.ts'
import type { Session } from './sessions.service.ts'

describe('sign-in gate', () => {
  const session: Session = { idHash: randomBytes(32), csrfToken: 'a'.repeat(64) }
  const request = (changes: Partial<GateRequest>): GateRequest => ({
    method: 'GET',
    route: '/api/v1/batches',
    sameOrigin: true,
    csrfToken: undefined,
    ...changes,
  })
  const code = (changes: Partial<GateRequest>, ready = true, signedIn?: Session) =>
    gateDecision(request(changes), ready, signedIn)?.code ?? 'allowed'

  test('status, the app’s own files and the callback need nothing', () => {
    for (const route of [
      '/api/v1/health',
      '/api/v1/readiness',
      '/api/v1/bootstrap',
      '/api/v1/session/callback',
      '/*',
      undefined,
    ]) {
      assert.strictEqual(code({ route }, false), 'allowed', route)
      assert.strictEqual(code({ route, method: 'HEAD' }, false), 'allowed', route)
    }
  })

  test('any other API route needs setup, then a session, then permissions', () => {
    for (const route of ['/api/v1/batches', '/api/v1/live', '/api/v1/added-later']) {
      assert.strictEqual(code({ route }, false, session), 'setup_required')
      assert.strictEqual(code({ route }), 'sign_in_required')
      assert.strictEqual(code({ route }, true, session), 'access_unverified')
    }
  })

  test('starting a sign-in needs this app’s exact Origin and nothing else', () => {
    const start = { method: 'POST', route: START_ROUTE }
    assert.strictEqual(code(start), 'allowed')
    assert.strictEqual(code({ ...start, sameOrigin: false }), 'access_denied')
    assert.strictEqual(code(start, false), 'setup_required')
    assert.strictEqual(code({ ...start, method: 'PUT' }), 'sign_in_required')
  })

  test('a command needs the session’s own token and this Origin', () => {
    const command = { method: 'POST', route: '/api/v1/session/sign-out' }
    const signed = { ...command, csrfToken: session.csrfToken }
    assert.strictEqual(code(signed, true, session), 'allowed')
    assert.strictEqual(code(signed), 'sign_in_required')
    assert.strictEqual(code({ ...signed, sameOrigin: false }, true, session), 'access_denied')
    for (const csrfToken of [undefined, '', 'b'.repeat(64), 'A'.repeat(64), ['a'.repeat(64)]]) {
      assert.strictEqual(code({ ...command, csrfToken }, true, session), 'access_denied')
    }
  })

  test('a write to no known route is refused, not passed on', () => {
    assert.strictEqual(code({ method: 'POST', route: undefined }), 'sign_in_required')
  })
})
