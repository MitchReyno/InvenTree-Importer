import { assert, describe, test } from 'vitest'
import { TEST_IDS } from './ids.ts'
import {
  bootstrapProblem,
  bootstrapReply,
  errorReply,
  healthReply,
  signInBootstrapReply,
} from './server.ts'

describe('server', () => {
  test('a configured server gives a token, and its history when it has a database', () => {
    assert.deepInclude(bootstrapReply(), {
      status: 'configured',
      csrf_token: 'c'.repeat(64),
      history_id: TEST_IDS.history,
    })
    assert.notProperty(bootstrapReply({}, { database: false }), 'history_id')
    assert.throws(
      () => bootstrapReply({ history_id: TEST_IDS.history }, { database: false }),
      'history_id with no database',
    )
  })

  test('a server not set up has no token to give', () => {
    const setup = { status: 'setup_required' as const }

    assert.isNull(bootstrapReply({ ...setup, csrf_token: null }).csrf_token)
    assert.throws(() => bootstrapReply(setup), 'csrf_token set with status setup_required')
    assert.throws(
      () => bootstrapReply({ csrf_token: null }),
      'csrf_token null with status configured',
    )
  })

  test('a sign-in server names missing permissions only with a denial, and a token only with a session', () => {
    assert.isNull(signInBootstrapReply({ status: 'sign_in_required' }).csrf_token)
    assert.deepEqual(signInBootstrapReply({ status: 'access_denied' }).missing_permissions, [
      'stock.change',
    ])
    assert.throws(
      () => signInBootstrapReply({ status: 'access_denied', missing_permissions: [] }),
      '0 missing permissions with status access_denied',
    )
    assert.throws(
      () => signInBootstrapReply({ status: 'access_unverified', csrf_token: null }),
      'csrf_token null with status access_unverified',
    )
  })

  test('media needs a database', () => {
    const reply = bootstrapReply({ media_enabled: true })
    const { history_id: _history, ...withoutHistory } = reply

    assert.isUndefined(bootstrapProblem(reply))
    assert.strictEqual(bootstrapProblem(withoutHistory), 'media_enabled with no database')
  })

  test('health and errors are replies their contracts accept', () => {
    assert.strictEqual(healthReply().status, 'ok')
    assert.deepInclude(errorReply('busy', 'Busy', 'wait'), { code: 'busy', recovery: 'wait' })
    assert.throws(() => errorReply('Not a code', '', 'none'), /^ErrorDto refuses .*\/code/)
  })
})
