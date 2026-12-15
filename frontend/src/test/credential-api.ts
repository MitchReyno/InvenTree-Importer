import { agentsClient } from '@invimport/contracts/client'

/**
 * Test support for the sign-in dialogs: a real agents client over a mocked transport, and
 * replies shaped as the intake API's credential routes send them
 * (`intake-server/src/agents/credentials/credential-routes.ts`). The client validates each reply against the
 * contract, so a reply here cannot exceed what the server can send.
 */

/** A CSRF token of the shape the client sends; the mocked transport never checks it. */
export const TEST_CSRF = 'c'.repeat(64)

/** The agents client the dialogs are given, sending through `transport`. */
export function credentialClient(transport: typeof fetch) {
  return agentsClient(location.origin, TEST_CSRF, transport)
}

/** The nth Claude store revision, as the API names it. */
export function revision(n: number) {
  return `7a000000-0000-4000-8000-${String(n).padStart(12, '0')}`
}

/** The nth ChatGPT device login id, as the guest's Codex names it. */
export function loginId(n: number) {
  return `6d1f2a40-0000-4000-8000-${String(n).padStart(12, '0')}`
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

/** `GET /agents/credentials/claude`. */
export const claudeRead = (saved: boolean, n = 1) => apiJson({ saved, revision: revision(n) })

/** `POST /agents/credentials/claude`, acknowledged. */
export const claudeChanged = (outcome: 'saved' | 'removed', n = 2) =>
  apiJson({ outcome, revision: revision(n) })

/** `POST /agents/credentials/codex` start, acknowledged: no user code. */
export const codexStarted = (n = 1) =>
  apiJson({ state: 'pending', login_id: loginId(n), verification_url: DEVICE_URL })

/** `POST /agents/credentials/codex` cancel or disconnect, acknowledged. */
export const codexEnded = (n?: number) =>
  apiJson(
    n === undefined ? { state: 'disconnected' } : { state: 'disconnected', login_id: loginId(n) },
  )

/** `POST /agents/credentials/codex/status` for a pending login, with its device code. */
export const codexPending = (n = 1, code = 'TEST-CODE') =>
  apiJson({ state: 'pending', login_id: loginId(n), verification_url: DEVICE_URL, user_code: code })

/** `POST /agents/credentials/codex/status` once the login has ended. */
export const codexState = (state: 'connected' | 'disconnected' | 'denied') => apiJson({ state })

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
