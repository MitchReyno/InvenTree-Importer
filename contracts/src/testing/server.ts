import type { BootstrapDto } from '../index.ts'
import { Bootstrap } from '../index.ts'
import { checked } from './checked.ts'
import { TEST_IDS } from './ids.ts'

/** The bootstrap reply of a configured server; `history_id` is left out without a database. */
export function bootstrapReply(
  overrides: Partial<BootstrapDto> = {},
  { database = true }: { database?: boolean } = {},
): BootstrapDto {
  const reply: BootstrapDto = {
    mode: Bootstrap.properties.mode.const,
    banner: Bootstrap.properties.banner.const,
    status: 'configured',
    actor_id: TEST_IDS.actor,
    target_id: TEST_IDS.target,
    target_context_id: TEST_IDS.targetContext,
    mutation_enabled: false,
    media_enabled: false,
    permission_gate: 'deferred_T11',
    csrf_token: 'c'.repeat(64),
    // `bootstrap` in `intake-server/src/config.ts` sends it only when the server has a history.
    ...(database ? { history_id: TEST_IDS.history } : {}),
    ...overrides,
  }
  return checked('Bootstrap', reply)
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
