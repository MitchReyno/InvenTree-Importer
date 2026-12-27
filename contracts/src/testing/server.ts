import type { BootstrapDto, DevelopmentKeyBootstrapDto, SignInBootstrapDto } from '../index.ts'
import { DevelopmentKeyBootstrap } from '../index.ts'
import { Type } from '@sinclair/typebox'
import { checked, checkedArgument, checkedPart } from './checked.ts'
import { TEST_IDS } from './ids.ts'

/**
 * Why no server could send `reply`, or `undefined`: a development-key server sends the token exactly
 * when credentials are configured, and a sign-in one exactly when there is a session
 * (`createServer` in `intake-server/src/api/server.ts`). Media needs the database
 * that also gives the history (`configuredMediaStore` in `main.ts`).
 */
export function bootstrapProblem(reply: BootstrapDto): string | undefined {
  const withoutToken = reply.status === 'setup_required' || reply.status === 'sign_in_required'
  if ((reply.csrf_token === null) !== withoutToken) {
    return `csrf_token ${reply.csrf_token === null ? 'null' : 'set'} with status ${reply.status}`
  }
  if (
    reply.mode === 'inventree-login' &&
    reply.missing_permissions.length > 0 !== (reply.status === 'access_denied')
  ) {
    return `${reply.missing_permissions.length} missing permissions with status ${reply.status}`
  }
  if (reply.media_enabled && reply.history_id === undefined) {
    return 'media_enabled with no database'
  }
  return undefined
}

/**
 * The bootstrap reply of a configured server. Without a database it has no history, so overrides
 * cannot add one, and no media.
 */
const BootstrapOptions = Type.Object(
  { database: Type.Optional(Type.Boolean()) },
  { additionalProperties: false },
)

export function bootstrapReply(
  overrides: Partial<DevelopmentKeyBootstrapDto> = {},
  options: { database?: boolean } = {},
): DevelopmentKeyBootstrapDto {
  checkedArgument('Bootstrap', overrides)
  checkedPart('BootstrapOptions', BootstrapOptions, options)
  const database = options.database ?? true
  const reply: DevelopmentKeyBootstrapDto = {
    mode: DevelopmentKeyBootstrap.properties.mode.const,
    banner: DevelopmentKeyBootstrap.properties.banner.const,
    status: 'configured',
    actor_id: TEST_IDS.actor,
    target_id: TEST_IDS.target,
    target_context_id: TEST_IDS.targetContext,
    mutation_enabled: false,
    media_enabled: false,
    permission_gate: 'not_checked',
    csrf_token: 'c'.repeat(64),
    // `bootstrap` in `intake-server/src/config.ts` sends it only when the server has a history.
    ...(database ? { history_id: TEST_IDS.history } : {}),
    ...overrides,
  }
  // The contract first, so a malformed field is named before the rules below read it.
  checked('Bootstrap', reply)
  const problem =
    (!database && reply.history_id !== undefined ? 'history_id with no database' : undefined) ??
    bootstrapProblem(reply)
  if (problem) {
    throw new Error(`Bootstrap refuses the built value: ${problem}`)
  }
  return reply
}

/** The bootstrap reply of a server in sign-in mode (`signInBootstrap` in `config.ts`). */
export function signInBootstrapReply(
  overrides: Partial<SignInBootstrapDto> = {},
): SignInBootstrapDto {
  checkedArgument('Bootstrap', overrides)
  const status = overrides.status ?? 'configured'
  const signedOut = status === 'setup_required' || status === 'sign_in_required'
  const reply: SignInBootstrapDto = {
    mode: 'inventree-login',
    status,
    missing_permissions: status === 'access_denied' ? ['stock.change'] : [],
    actor_id: TEST_IDS.actor,
    target_id: TEST_IDS.target,
    target_context_id: TEST_IDS.targetContext,
    mutation_enabled: false,
    media_enabled: false,
    csrf_token: signedOut ? null : 'c'.repeat(64),
    history_id: TEST_IDS.history,
    ...overrides,
  }
  checked('Bootstrap', reply)
  const problem = bootstrapProblem(reply)
  if (problem) {
    throw new Error(`Bootstrap refuses the built value: ${problem}`)
  }
  return reply
}

export function healthReply() {
  return checked('Health', { status: 'ok', api_version: 'bench-intake-app/1' } as const)
}

/** An error reply body; the server's error handler always names a correlation ID. */
export function errorReply(
  code: string,
  message: string,
  recovery: 'refresh' | 'wait' | 'review' | 'none',
) {
  return checked('ErrorDto', { code, message, recovery, correlation_id: 'req-1' })
}
