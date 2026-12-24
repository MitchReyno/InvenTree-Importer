import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { schemas, type SignInFailure, type SignInStartDto } from '@invimport/contracts'
import { log } from '#/events/log.ts'
import type { accessChecks } from './checks.service.ts'
import { stored, type AccessContext } from './context.ts'
import { clearCookie, readCookie, setCookie } from './cookies.ts'
import { START_ROUTE, SESSION_ROUTES, type SignInGate } from './gate.ts'
import { ProviderError } from './provider.ts'
import { appPath } from './return-path.ts'
import {
  CALLBACK_PATH,
  completeSignIn,
  forgetLogins,
  LOGIN_LIFETIME_MS,
  startSignIn,
} from './sign-in.service.ts'
import {
  endSession,
  endUnusableSessions,
  recordActivity,
  revokeTokens,
  SESSION_LIMIT_MS,
} from './sessions.service.ts'

const seconds = (ms: number) => Math.floor(ms / 1000)

const failurePage = (reason: SignInFailure) => `/?sign_in=${reason}`

/** Signing in and out. The gate has already decided who reaches these. */
export function registerAccess(
  app: FastifyInstance,
  context: AccessContext,
  gate: SignInGate,
  checks: ReturnType<typeof accessChecks>,
) {
  const revoking = new Set<Promise<void>>()

  /** Revokes without making the browser wait; the server waits for it before it closes. */
  function revokeLater(refreshToken: string) {
    const run = revokeTokens(context, refreshToken).finally(() => revoking.delete(run))
    revoking.add(run)
  }

  // The gate refuses these too; this keeps tokens nobody can use from staying in the database.
  app.addHook('onReady', async () => {
    await forgetLogins(context.pool)
    await endUnusableSessions(context)
  })
  app.addHook('onClose', async () => {
    await Promise.all(revoking)
  })

  function refuse(request: FastifyRequest, reply: FastifyReply, status: number, code: string) {
    return reply.code(status).send({
      code,
      message: 'Sign-in could not be completed.',
      recovery: status === 503 ? 'wait' : 'none',
      correlation_id: request.id,
    })
  }

  app.post<{ Body: SignInStartDto }>(
    START_ROUTE,
    { schema: { body: schemas.SignInStart, response: { 200: schemas.SignInStarted } } },
    async (request, reply) => {
      const publicOrigin = gate.publicOriginOf(request)
      const returnPath = appPath(request.body.return_path)
      if (publicOrigin === undefined || returnPath === undefined) {
        return refuse(request, reply, 400, 'invalid_request')
      }
      const browser = readCookie(request.headers.cookie, 'intake_login', publicOrigin)
      let started
      try {
        started = await startSignIn(context, { publicOrigin, returnPath, browser })
      } catch (error) {
        if (!(error instanceof ProviderError)) {
          throw error
        }
        log.warn({ event: 'sign_in_start_failed', error })
        return refuse(request, reply, 503, 'sign_in_unavailable')
      }
      reply.header(
        'set-cookie',
        setCookie('intake_login', started.browser, publicOrigin, seconds(LOGIN_LIFETIME_MS)),
      )
      return { authorization_url: started.authorizationUrl }
    },
  )

  // A page the browser navigates to, so every ending is a page of the app.
  app.get(CALLBACK_PATH, async (request, reply) => {
    const publicOrigin = gate.publicOriginOf(request)
    if (publicOrigin === undefined) {
      return reply.redirect(failurePage('failed'), 303)
    }
    const { cookie } = request.headers
    let result
    try {
      result = await completeSignIn(
        context,
        {
          publicOrigin,
          query: new URL(request.url, publicOrigin).search,
          browser: readCookie(cookie, 'intake_login', publicOrigin),
          sessionId: readCookie(cookie, 'intake_session', publicOrigin),
        },
        revokeLater,
      )
    } catch (error) {
      log.error({ event: 'sign_in_failed', error })
      return reply.redirect(failurePage('failed'), 303)
    }
    if (result.kind === 'refused') {
      return reply.redirect(failurePage(result.reason), 303)
    }
    // So the page opens already knowing; bootstrap says what this found.
    await checks.checkAgain(stored(result.sessionId)).catch((error: unknown) => {
      log.warn({ event: 'sign_in_check_failed', error })
    })
    return reply
      .header('set-cookie', [
        setCookie('intake_session', result.sessionId, publicOrigin, seconds(SESSION_LIMIT_MS)),
        clearCookie('intake_login', publicOrigin),
      ])
      .redirect(result.returnPath, 303)
  })

  app.post(
    `${SESSION_ROUTES}activity`,
    { schema: { response: { 200: schemas.SignInActivity } } },
    async (request, reply) => {
      if (!(await recordActivity(context, gate.sessionOf(request)!))) {
        return refuse(request, reply, 401, 'sign_in_required')
      }
      return { status: 'active' }
    },
  )

  app.post(
    `${SESSION_ROUTES}check`,
    { schema: { response: { 200: schemas.SignInChecked } } },
    async (request) => {
      await checks.checkAgain(gate.sessionOf(request)!.idHash)
      return { status: 'checked' }
    },
  )

  app.post(
    `${SESSION_ROUTES}sign-out`,
    { schema: { response: { 200: schemas.SignedOut } } },
    async (request, reply) => {
      const tokens = await endSession(context, gate.sessionOf(request)!.idHash)
      if (tokens) {
        revokeLater(tokens.refreshToken)
      }
      reply.header('set-cookie', clearCookie('intake_session', gate.publicOriginOf(request)!))
      return { status: 'signed_out' }
    },
  )
}
