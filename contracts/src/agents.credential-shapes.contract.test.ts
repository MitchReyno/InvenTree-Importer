import { describe, expect, test } from 'vitest'
import { conforms } from './index.ts'

const idempotency_key = '10000000-0000-4000-8000-000000000001'
const body = 'A1b2_C3d4-E5f6G7h8'

function claudeKey(key: string) {
  return conforms('CredentialCheck', {
    idempotency_key,
    provider: 'claude',
    authentication: 'api_key',
    key,
  })
}

function codexKey(key: string) {
  return conforms('CredentialCheck', {
    idempotency_key,
    provider: 'codex',
    authentication: 'api_key',
    key,
  })
}

function claudeToken(token: string) {
  return conforms('CredentialCheck', {
    idempotency_key,
    provider: 'claude',
    authentication: 'subscription',
    token,
  })
}

describe('credential check shapes', () => {
  test('a Claude API key is a legacy or a personal Console key', () => {
    expect(claudeKey(`sk-ant-api03-${body}`)).toBe(true)
    expect(claudeKey(`sk-ant-usr-${body}`)).toBe(true)
    expect(claudeKey(`sk-ant-svc01-${body}`)).toBe(true)
  })

  test('a setup token, an Admin API key or a mangled key is not a Claude API key', () => {
    for (const key of [
      `sk-ant-oat01-${body}`,
      `sk-ant-oat-${body}`,
      `sk-ant-admin01-${body}`,
      `sk-ant-admin-${body}`,
      `sk-ant-ort01-${body}`,
      `sk-ant-sid01-${body}`,
      'sk-ant-usr-short',
      `sk-ant-${body}`,
      `sk-ant-USR-${body}`,
      ` sk-ant-usr-${body}`,
      `sk-ant-usr-${body} `,
      `sk-proj-${body}`,
    ]) {
      expect(claudeKey(key), key).toBe(false)
    }
  })

  test('the token and OpenAI key shapes are unchanged by the wider Claude key', () => {
    expect(claudeToken(`sk-ant-oat01-${body}`)).toBe(true)
    expect(claudeToken(`sk-ant-usr-${body}`)).toBe(false)
    expect(codexKey(`sk-proj-${body}`)).toBe(true)
    expect(codexKey(`sk-ant-usr-${body}`)).toBe(false)
  })
})
