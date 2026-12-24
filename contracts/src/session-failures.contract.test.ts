import { Value } from '@sinclair/typebox/value'
import { assert, describe, test } from 'vitest'
import {
  CLAUDE_ERROR_KINDS,
  CODEX_ERROR_KINDS,
  CODEX_ITEM_TYPES,
  CODEX_REQUEST_METHODS,
  SESSION_FAILURE_CODES,
  SessionFailureCause,
  SessionProviderError,
  SessionRefusedTool,
} from './session-failures.ts'

const ERROR = { kind: 'overloaded', result: null, http_status: 529 }
const REFUSED = { event: 'item', type: 'mcpToolCall', server: 'intake', tool: 'unknown' }

describe('session-failures', () => {
  test('a provider’s error is a kind either provider has, or unknown', () => {
    const error = (change: object) => Value.Check(SessionProviderError, { ...ERROR, ...change })

    for (const kind of ['unknown', ...CLAUDE_ERROR_KINDS, ...CODEX_ERROR_KINDS]) {
      assert.isTrue(error({ kind }), kind)
    }
    assert.isFalse(error({ kind: 'the provider’s own words' }))
    assert.isTrue(error({ result: 'error_max_turns' }))
    assert.isFalse(error({ result: 'error' }))
    assert.isFalse(error({ message: 'the provider’s own words' }))
  })

  test('an HTTP status is one, or none', () => {
    const status = (http_status: unknown) =>
      Value.Check(SessionProviderError, { ...ERROR, http_status })

    assert.deepEqual([100, 599, null].map(status), [true, true, true])
    assert.deepEqual([99, 600, 429.5, '429'].map(status), [false, false, false, false])
  })

  test('a refused tool is named from the lists alone', () => {
    const refused = (change: object) => Value.Check(SessionRefusedTool, { ...REFUSED, ...change })

    for (const type of ['unknown', ...CODEX_ITEM_TYPES, ...CODEX_REQUEST_METHODS]) {
      assert.isTrue(refused({ type }), type)
    }
    assert.isTrue(refused({ server: null, tool: null }))
    assert.isTrue(refused({ server: 'codex', tool: 'read_mcp_resource' }))
    assert.isFalse(refused({ type: 'item/unlisted' }))
    assert.isFalse(refused({ server: 'another server' }))
    assert.isFalse(refused({ tool: 'another tool' }))
  })

  test('a cause is a listed code, with the provider’s error where one was recorded', () => {
    const cause = (change: object) =>
      Value.Check(SessionFailureCause, { code: 'agent_timeout', provider: null, ...change })

    for (const code of SESSION_FAILURE_CODES) {
      assert.isTrue(cause({ code }), code)
    }
    assert.isTrue(cause({ provider: 'claude', provider_error: ERROR }))
    assert.isFalse(cause({ code: 'agent_exploded' }))
    assert.isFalse(cause({ provider: 'gemini' }))
    assert.isFalse(cause({ provider_error: null }))
  })
})
