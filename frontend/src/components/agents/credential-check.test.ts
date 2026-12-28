import { describe, expect, it } from 'vitest'
import { validate } from '@invimport/contracts'
import type { CredentialFailure } from './credential-failure'
import {
  checkProblem,
  checkRequest,
  kindKey,
  kindText,
  shapeProblem,
  type PastedKind,
} from './credential-check'

const TOKEN: PastedKind = { provider: 'claude', method: 'subscription' }
const CLAUDE_KEY: PastedKind = { provider: 'claude', method: 'api_key' }
const OPENAI_KEY: PastedKind = { provider: 'codex', method: 'api_key' }

/** Texts of each credential's shape; none is a real one. */
const token = `sk-ant-oat01-${'a'.repeat(95)}`
const claudeKey = `sk-ant-api03-${'a'.repeat(95)}`
const openaiKey = `sk-proj-${'a'.repeat(60)}`

const KEY = '20000000-0000-4000-8000-000000000001'

describe('shapeProblem', () => {
  it('takes each kind’s own shape', () => {
    expect(shapeProblem(TOKEN, token)).toBeUndefined()
    expect(shapeProblem(CLAUDE_KEY, claudeKey)).toBeUndefined()
    expect(shapeProblem(OPENAI_KEY, openaiKey)).toBeUndefined()
  })

  it('says when it is the other sign-in’s', () => {
    expect(shapeProblem(TOKEN, claudeKey)).toMatch(/^That looks like an API key, not a sub/)
    expect(shapeProblem(CLAUDE_KEY, token)).toMatch(/^That looks like a subscription token/)
    expect(shapeProblem(OPENAI_KEY, claudeKey)).toMatch(/^That looks like an Anthropic credential/)
  })

  it('asks for the whole of anything else', () => {
    expect(shapeProblem(TOKEN, '')).toBe('Paste the token first.')
    expect(shapeProblem(OPENAI_KEY, '')).toBe('Paste the key first.')
    expect(shapeProblem(CLAUDE_KEY, 'hello')).toMatch(/^That doesn’t look like a key\./)
    expect(shapeProblem(TOKEN, ` ${token}`)).toMatch(/nothing before or after it/)
  })
})

describe('checkRequest', () => {
  it('sends the text as its kind, under the key given', () => {
    const requests = [
      checkRequest(TOKEN, token, KEY),
      checkRequest(CLAUDE_KEY, claudeKey, KEY),
      checkRequest(OPENAI_KEY, openaiKey, KEY),
    ]

    expect(requests).toEqual([
      { idempotency_key: KEY, provider: 'claude', authentication: 'subscription', token },
      { idempotency_key: KEY, provider: 'claude', authentication: 'api_key', key: claudeKey },
      { idempotency_key: KEY, provider: 'codex', authentication: 'api_key', key: openaiKey },
    ])
    for (const request of requests) {
      expect(() => validate('CredentialCheck', request)).not.toThrow()
    }
  })

  it('names each kind', () => {
    expect([TOKEN, CLAUDE_KEY, OPENAI_KEY].map(kindKey)).toEqual([
      'claude.subscription',
      'claude.api_key',
      'codex.api_key',
    ])
    expect(kindText(OPENAI_KEY).vendor).toBe('OpenAI')
  })
})

describe('checkProblem', () => {
  const problem = (failure: CredentialFailure, kind: PastedKind = TOKEN) =>
    checkProblem(kind, failure)

  const refused = (code: string) => problem({ kind: 'refused', code })

  it('offers no resend when nothing was sent, or the database changed', () => {
    expect(problem({ kind: 'not_sent', block: 'update_required' })).toEqual({
      text: 'This app needs an update before it can change sign-ins. Nothing was sent.',
      again: false,
    })
    expect(problem({ kind: 'boundary' })).toMatchObject({ again: false })
  })

  it('offers one when no answer came, or the text was refused', () => {
    expect(problem({ kind: 'unknown' })).toMatchObject({
      text: expect.stringContaining('didn’t answer'),
      again: true,
    })
    expect(problem({ kind: 'spent' })).toMatchObject({
      text: expect.stringContaining('answer was lost'),
      again: true,
    })
    expect(problem({ kind: 'refused', code: 'credential_refused' }, OPENAI_KEY)).toMatchObject({
      text: expect.stringMatching(/^Invalid key: OpenAI refused it\./),
      again: true,
    })
  })

  it('tells the agent VM’s limits apart from its being out of reach', () => {
    expect(refused('credential_hold_limit').text).toMatch(/^Too many checked tokens/)
    expect(refused('credential_version_limit').text).toMatch(/no room for another token/)
    expect(refused('credential_vm_unreachable')).toEqual({
      text: 'Couldn’t reach the agent VM. Check that it is running and paired, then try again.',
      again: true,
    })
  })
})
