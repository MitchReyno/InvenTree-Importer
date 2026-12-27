import type { SignInBootstrapDto } from '@invimport/contracts'
import { signInBootstrapReply } from '@invimport/contracts/testing'
import { vi } from 'vitest'
import { appServer } from './app-feature'
import { fail, type FakeRequest } from './fake-intake'

export const AUTHORIZATION = 'https://inventree.test/o/authorize/?state=abc'

type Access = Exclude<SignInBootstrapDto['status'], 'setup_required' | 'sign_in_required'>

/**
 * The shared batch behind a server in sign-in mode. It decides each request as
 * `intake-server/src/access/gate.ts` does (`gateDecision`, `accessRefusal`), from a session the
 * test starts, ends and changes.
 */
export function signInServer(options: { signedIn?: boolean } = {}) {
  const server = appServer()
  const state = {
    ready: true,
    session: options.signedIn ? { token: 'a'.repeat(64), access: 'configured' as Access } : null,
    /** The permissions a denial names. */
    missing: ['stock.change'],
    /** What InvenTree answers the next time it is asked for the user's permissions. */
    nextCheck: undefined as Access | undefined,
  }
  let sessions = 0
  // A live subscription carries the session's token (`ownsToken` in `gate.ts`).
  server.csrf = state.session?.token ?? server.csrf

  const refuse = (status: number, code: string) => fail(status, code, 'none', 'Refused.')

  const ownsToken = (request: FakeRequest) =>
    request.headers.get('x-intake-csrf') === state.session?.token

  // `gateDecision`: setup, then the session, then its token; starting a sign-in needs neither.
  function sessionRefusal(request: FakeRequest) {
    if (!state.ready) {
      return refuse(503, 'setup_required')
    }
    if (!state.session) {
      return refuse(401, 'sign_in_required')
    }
    return request.method !== 'GET' && !ownsToken(request)
      ? refuse(403, 'access_denied')
      : undefined
  }

  // `accessRefusal`.
  server.guard = (request) => {
    if (request.path === '/api/v1/bootstrap') {
      return undefined
    }
    const access = state.session?.access
    return (
      sessionRefusal(request) ??
      (access === 'access_denied' || access === 'access_unverified'
        ? refuse(403, access)
        : undefined)
    )
  }

  // `access` in `gate.ts`, with the identity `signInBootstrap` adds in `config.ts`.
  const bootstrap = (request: FakeRequest): SignInBootstrapDto => {
    const status = !state.ready ? 'setup_required' : (state.session?.access ?? 'sign_in_required')
    return signInBootstrapReply({
      ...server.identity,
      history_id: request.history!,
      status,
      missing_permissions: status === 'access_denied' ? state.missing : [],
      csrf_token: state.ready ? (state.session?.token ?? null) : null,
    })
  }

  server.on('GET /api/v1/bootstrap', bootstrap)

  // `routes.ts`: only starting works without a session.
  const { intake } = server
  intake.on('POST /api/v1/session/sign-in', () =>
    state.ready ? { authorization_url: AUTHORIZATION } : refuse(503, 'setup_required'),
  )
  intake.on(
    'POST /api/v1/session/activity',
    (request) => sessionRefusal(request) ?? { status: 'active' },
  )
  intake.on('POST /api/v1/session/check', (request) => {
    const refused = sessionRefusal(request)
    if (refused) {
      return refused
    }
    state.session!.access = state.nextCheck ?? state.session!.access
    return { status: 'checked' }
  })
  intake.on('POST /api/v1/session/sign-out', (request) => {
    const refused = sessionRefusal(request)
    if (refused) {
      return refused
    }
    state.session = null
    return { status: 'signed_out' }
  })

  return {
    server,
    state,
    bootstrap,
    /** The callback made a session, which always has a new token. */
    signIn(access: Access = 'configured') {
      sessions += 1
      state.session = { token: String(sessions).repeat(64), access }
      server.csrf = state.session.token
    },
    /** The session expired, or was ended in another tab. */
    endSession() {
      state.session = null
    },
    setAccess(access: Access) {
      state.session!.access = access
      state.nextCheck = access
    },
    sent: (path: string) =>
      intake.requests.filter((request) => request.path === `/api/v1/session/${path}`),
  }
}

/** The tab a sign-in opens. */
export function fakeTab() {
  const tab = { opener: window as unknown, location: { replace: vi.fn() }, close: vi.fn() }
  vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
  return tab
}
