import type { PoolClient } from 'pg'
import { validate } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, beforeEach, describe, test, vi } from 'vitest'
import { ToolRefusal } from './refusal.ts'
import type { SessionToolContext } from './session-tool-context.ts'
import { readTagsTool } from './tags-tool.service.ts'

// The session's transactions, the batch's settings and the exchange with the web process, each with
// its own tests; this file covers what the tool asks and what it answers.
const held = vi.hoisted(() => ({
  stage: 'research',
  sealed: true,
  auto: true,
  asked: [] as unknown[],
  limited: false,
  /** InvenTree's tags whose names hold the words (`search_fields` of `TagList`, common/api.py). */
  settled: {} as unknown,
  /** Runs while the tool waits, outside its transactions. */
  meanwhile: () => {},
}))
vi.mock('./session-envelope.service.ts', async (original) => ({
  ...(await original<object>()),
  withSession: async (
    _context: unknown,
    _token: string,
    _options: unknown,
    work: (client: PoolClient, principal: unknown) => Promise<unknown>,
  ) => {
    const answer = async () => {
      try {
        return await work({} as PoolClient, { batchId: 'batch', manifest: { stage: held.stage } })
      } catch (error) {
        if (error instanceof ToolRefusal) {
          const issues = error.listIssues()
          return {
            ok: false,
            error: error.code,
            message: error.message,
            ...(issues ? { issues } : {}),
            pending_inbox: 0,
          }
        }
        throw error
      }
    }
    const result = await answer()
    validate('SessionToolResult', result)
    return { result }
  },
  ok: async (_client: unknown, _principal: unknown, extra: object = {}) => ({
    ok: true,
    pending_inbox: 0,
    ...extra,
  }),
}))
vi.mock('#/capture/context-input.ts', async (original) => ({
  ...(await original<object>()),
  automationRequested: () => held.sealed,
}))
vi.mock('#/capture/settings-intent.service.ts', async (original) => ({
  ...(await original<object>()),
  autoTagsOn: async () => held.auto,
}))
vi.mock('#/agents/catalogue-lookup/ask.service.ts', () => ({
  requestLookup: async (_client: unknown, _config: unknown, _principal: unknown, ask: unknown) => {
    held.asked.push(ask)
    return held.limited ? null : 'lookup'
  },
  settledLookup: async () => {
    held.meanwhile()
    return held.settled
  },
}))

const read = async (args: object = {}) =>
  (
    await readTagsTool(
      { config: { targetContextId: testId('9', 3) } } as SessionToolContext,
      'token',
      args,
    )
  ).result as { ok: boolean; error?: string; tags?: unknown }

describe('reading InvenTree’s tags', () => {
  beforeEach(() => {
    Object.assign(held, {
      stage: 'research',
      sealed: true,
      auto: true,
      asked: [],
      limited: false,
      settled: { state: 'answered', matches: [{ pk: '1', name: 'Surface mount' }], total: 1 },
      meanwhile: () => {},
    })
  })

  test('only a Research session sealed with Auto on may, while it is still on', async () => {
    for (const change of [{ stage: 'images' }, { sealed: false }, { auto: false }]) {
      Object.assign(held, { stage: 'research', sealed: true, auto: true }, change)
      assert.strictEqual((await read()).error, 'tool_not_allowed')
    }
    assert.deepEqual(held.asked, [])
  })

  test('the names it found are given with how many InvenTree has', async () => {
    assert.deepEqual((await read({ search: ' surface mount ' })).tags, {
      state: 'searched',
      names: ['Surface mount'],
      total: 1,
    })
    // An instance whose only tag it is.
    await read()
    assert.deepEqual(held.asked, [
      { model: 'tag', query: 'surface mount' },
      { model: 'tag', query: null },
    ])
  })

  test('a search that wasn’t made says so', async () => {
    held.settled = { state: 'expired' }
    assert.deepEqual((await read()).tags, { state: 'not_searched', reason: 'unavailable' })
    held.limited = true
    assert.deepEqual((await read()).tags, { state: 'not_searched', reason: 'limit_reached' })
  })

  test('Auto turned off during the wait refuses the answer', async () => {
    held.meanwhile = () => {
      held.auto = false
    }
    assert.strictEqual((await read()).error, 'tool_not_allowed')
  })
})
