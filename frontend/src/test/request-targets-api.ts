import { validationIssues, type AgentSessionListDto } from '@invimport/contracts'
import { bootstrapReply } from '@invimport/contracts/testing'
import { agentSettings } from './agent-settings'
import { sessionList } from './agent-sessions'
import { fakeIntake } from './fake-intake'
import { builtinModelCatalog } from './model-catalog'

/**
 * A query its route's handler accepts. A refused one fails the fake's check, since the server
 * would answer 400: Fastify checks the route's querystring schema, and a repeated key is an array
 * the string-only schemas refuse.
 */
function accepted(schema: 'AgentSessionQuery' | 'CaptureListQuery', query: URLSearchParams) {
  const value: Record<string, string> = Object.fromEntries(query)
  const issues = validationIssues(schema, value).map((issue) => issue.path || '/')
  if (issues.length > 0 || [...query.keys()].length !== Object.keys(value).length) {
    throw new Error(`refused_query: ${schema} ${issues.join(', ') || 'repeated key'}`)
  }
  return value
}

/**
 * The synthetic API `scripts/check-request-targets.cjs` answers the page with, so the home page,
 * Settings and Agents mount instead of stopping at the bootstrap error. It is the fake server, so
 * every reply is checked against the contracts. It models one deployment: a ready local server
 * on the fake inventory profile with an owned test deployment and no read origin configured, no batches or runs, agent settings saved once with Claude
 * turned on but no provider signed in, and no agent sessions. Each route names the `intake-server/src` handler whose reply it stands for.
 */
export function requestTargetsApi() {
  const intake = fakeIntake({ check: 'manual' })
  const { actor_id, target_id, target_context_id } = bootstrapReply({})
  const identity = { actor_id, target_id, target_context_id }
  const settings = agentSettings('1', {
    provider: 'claude',
    authentication: 'subscription',
    model: 'sonnet',
  })
  const checkedAt = '2026-11-24T05:00:00.000Z'
  const noKey = { state: 'not_saved', version_id: null, saved_at: null, checked_at: null } as const

  /** The inbox, identity and batch lists, each empty for an accepted capture-list query. */
  function emptyCaptureList({ query }: { query: URLSearchParams }) {
    accepted('CaptureListQuery', query)
    return { batches: [], truncated: false }
  }

  intake
    // `registerHeader` (header/routes.ts): with no target URL, `connectionStatus`'s
    // `unconfigured()` (header/connection.ts) answers without probing. `kind` is the fake
    // profile's (`devConfig`, config.ts); the writes are `applyTarget`'s for an owned test
    // deployment (operations/apply-target.service.ts), as `main.ts` passes them in.
    .on('GET /api/v1/connection-status', () => ({
      ...identity,
      target: {
        state: 'unconfigured',
        freshness: 'unobserved',
        observed_at: null,
        failure_code: null,
        navigation_url: null,
        label: null,
        kind: 'owned_test',
        writes: 'owned_test',
        write_label: null,
        writer_username: null,
      },
    }))
    // `registerHeader`: `headerWork` (header/work.ts) with no batch work, sessions or pauses
    // sends every list, empty.
    .on('GET /api/v1/header-work', () => ({
      ...identity,
      observed_at: checkedAt,
      work: [],
      active_sessions: [],
      batch_steps: [],
      paused_batches: [],
      paused_truncated: false,
      work_truncated: false,
      sessions_truncated: false,
      match_batches: [],
      lane_occupied: false,
    }))
    // `registerProcessing` (processing/routes.ts), `registerManual` (review/routes.ts) and
    // `registerCapture` (capture/routes.ts): the lists of a database with no batches.
    .on('GET /api/v1/processing-activity', () => ({
      jobs: [],
      lane_occupied: false,
      truncated: false,
    }))
    .on('GET /api/v1/activity', () => ({ runs: [], truncated: false }))
    .on('GET /api/v1/inbox/identities', emptyCaptureList)
    .on('GET /api/v1/batches', emptyCaptureList)
    .on('GET /api/v1/inbox', emptyCaptureList)
    // `registerReadiness` (operations/readiness.ts): ready on a compatible schema, applying to the
    // same owned test deployment.
    .on('GET /api/v1/readiness', () => ({
      status: 'ready',
      api_version: 'bench-intake-app/1',
      deployment: 'restricted-local-development',
      identity: 'deferred_T11',
      web: 'unavailable',
      media: 'disabled',
      updates: 'websocket-with-polling-fallback',
      apply: 'separately-supervised',
      apply_target: 'owned_test',
    }))
    // `registerCapture`: `readBatchDefaults` (capture/batch-defaults.service.ts) with none saved yet.
    .on('GET /api/v1/batch-defaults', () => ({ revision: '0', location: null, supplier: null }))
    // `registerAgents` (agents/routes.ts) for the rest: `readAgentSettings` (agents/settings.service.ts)
    // after one save, and provider status as `claudeView` and `codexView`
    // (agents/providers/provider-status.service.ts) give it with no credential saved and no ChatGPT sign-in.
    .on('GET /api/v1/agent-settings', () => settings)
    .on('GET /api/v1/agents/models', () => builtinModelCatalog(settings))
    // TODO(#786): the query is not checked against `ProviderStatusQuery`, as the route checks it.
    // Asked for them, a VM profile adds its credential records under the settings revision
    // (`credentialStatus` in agents/credentials/credential-status.service.ts): none chosen here.
    .on('GET /api/v1/agents/provider-status', ({ query }) => ({
      ...(query.get('credentials') === 'true'
        ? {
            credentials: {
              settings_revision: settings.revision,
              claude: { api_key: noKey },
              codex: { api_key: noKey },
            },
          }
        : {}),
      claude: { state: 'not_saved', checked_at: checkedAt, last_sign_in_failure: null },
      codex: {
        state: 'signed_out',
        checked_at: checkedAt,
        refreshing: false,
        last_sign_in_failure: null,
      },
      read_at: checkedAt,
    }))
    .on('GET /api/v1/agents/sign-in-failures', () => ({ claude: null, codex: null }))
    // `readReadiness` (agents/agent-readiness.service.ts) on a profile with no agent VM and no host
    // keys: only a provider that is off can't run, and a default provider that is off is not reported.
    .on('GET /api/v1/agents/readiness', () =>
      settings.providers.claude.enabled || settings.providers.codex.enabled
        ? { state: 'ready' }
        : { state: 'no_provider_can_run', reasons: { claude: 'off', codex: 'off' } },
    )
    // `sessionQuery` (agents/routes.ts) checks the query; `listAgentSessions`
    // (agents/session/sessions.service.ts) refuses day bounds that are not both given in order, and
    // echoes the filter asked for, `all` by default.
    .on('GET /api/v1/agent-sessions', ({ query }) => {
      // TODO(#786): a cursor that passes the schema but the server cannot decode is still answered.
      const asked = accepted('AgentSessionQuery', query)
      const bounds = [asked.day_start, asked.day_end].filter((bound) => bound !== undefined)
      const ordered = Date.parse(asked.day_start ?? '') < Date.parse(asked.day_end ?? '')
      if (
        (bounds.length > 0 && !(bounds.length === 2 && ordered)) ||
        (asked.filter === 'done_today' && bounds.length === 0)
      ) {
        throw new Error('refused_query: invalid_session_query')
      }
      return sessionList({
        filter: (asked.filter ?? 'all') as AgentSessionListDto['filter'],
        paused_batch_ids: [],
      })
    })
  return intake
}
