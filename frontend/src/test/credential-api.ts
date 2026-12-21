import type { CredentialHoldDto } from '@invimport/contracts'
import { agentsClient } from '@invimport/contracts/client'

/**
 * Test support for the credential dialogs: a real agents client over a mocked transport, and
 * replies shaped as the intake API's hold routes send them
 * (`intake-server/src/agents/credentials/credential-routes.ts`). The client validates each reply against the
 * contract, so a reply here cannot exceed what the server can send.
 */

/** A CSRF token of the shape the client sends; the mocked transport never checks it. */
export const TEST_CSRF = 'c'.repeat(64)

/** The agents client the dialogs are given, sending through `transport`. */
export function credentialClient(transport: typeof fetch) {
  return agentsClient(location.origin, TEST_CSRF, transport)
}

/** The nth ChatGPT device login id, as the guest's Codex names it. */
export function loginId(n: number) {
  return `6d1f2a40-0000-4000-8000-${String(n).padStart(12, '0')}`
}

/** The nth held credential's id, as the intake server names holds. */
export function holdId(n: number) {
  return n.toString(16).padStart(32, '0')
}

export const HOLDS = '/api/v1/agents/credentials/holds'

export const RELEASE = `${HOLDS}/release`

export const CODEX_HOLDS = `${HOLDS}/codex`

export const CODEX_HOLD_STATUS = `${HOLDS}/codex/status`

/** The nth held credential: a Claude API key the provider accepted, unless said otherwise. */
export function hold(n: number, overrides: Partial<CredentialHoldDto> = {}): CredentialHoldDto {
  return {
    hold_id: holdId(n),
    provider: 'claude',
    authentication: 'api_key',
    checked_at: '2026-12-17T01:00:00.000Z',
    expires_at: '2026-12-17T02:00:00.000Z',
    checked: 'provider',
    model_count: 14,
    models: null,
    ...overrides,
  }
}

export const DEVICE_URL = 'https://auth.openai.com/codex/device'

export function apiJson(body: unknown, status = 200) {
  return Response.json(body, { status })
}

/** A refusal as the API's error handler sends it. */
export function apiError(code: string, status: number) {
  return Response.json(
    { code, message: 'Refused.', recovery: 'none', correlation_id: 'test' },
    { status },
  )
}

/** `POST /agents/credentials/holds`: the agent VM checked the credential and holds it. */
export const held = (n: number, overrides: Partial<CredentialHoldDto> = {}) =>
  apiJson(hold(n, overrides))

/** `POST /agents/credentials/holds/release`, acknowledged. */
export const released = (n: number) => apiJson({ hold_id: holdId(n), released: true })

/** `POST /agents/credentials/holds/codex` start, acknowledged: no user code. */
export const codexStarted = (n = 1) =>
  apiJson({ state: 'pending', login_id: loginId(n), verification_url: DEVICE_URL })

/** `POST /agents/credentials/holds/codex` cancel, acknowledged. */
export const codexCancelled = (n = 1) => apiJson({ state: 'disconnected', login_id: loginId(n) })

/** `POST /agents/credentials/holds/codex/status` for a pending login, with its device code. */
export const codexPending = (n = 1, code = 'TEST-CODE') =>
  apiJson({ state: 'pending', login_id: loginId(n), verification_url: DEVICE_URL, user_code: code })

/** The status once ChatGPT confirmed the account: the agent VM holds the nth sign-in. */
export const codexHeld = (n = 1) =>
  apiJson({
    state: 'held',
    hold: hold(n, { provider: 'codex', authentication: 'subscription', model_count: null }),
  })

/** The status once the login ended with no account. */
export const codexEnded = (state: 'disconnected' | 'denied') => apiJson({ state })

/** One request the dialogs sent, as the mocked transport received it. */
export type SentCall = { method: string; path: string; body: Record<string, unknown> | undefined }

/** Every request a mocked transport received, in order. */
export function sentCalls(transport: { mock: { calls: Parameters<typeof fetch>[] } }): SentCall[] {
  return transport.mock.calls.map(([input, init]) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.origin)
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    return { method: init?.method ?? 'GET', path: url.pathname, body }
  })
}
