import type {
  AgentSessionQueryDto,
  ProviderCheckDto,
  AgentProviderId,
  AgentSettingsUpdateDto,
  CodexHoldCommandDto,
  CodexHoldPollDto,
  CredentialCheckDto,
  CredentialReleaseDto,
  ClaudeCredentialChangeDto,
  CodexSignInCommandDto,
  CodexSignInPollDto,
} from './agents.ts'
import type { AgentModelCatalogRefreshDto } from './agent-model-catalog.ts'
import { successfulData } from './client-policy.ts'
import { typedClient } from './client-runtime.ts'

export function agentsClient(baseUrl: string, csrfToken: string, transport: typeof fetch = fetch) {
  const client = typedClient(baseUrl, transport, csrfToken)
  return {
    /** `jobId` is the lot the recovery is for, as its history gives it; the attempt's job by default. */
    failure: (attemptId: string, failureId: string, jobId?: string) =>
      successfulData(
        client.GET('/api/v1/agent-sessions/{attemptId}/failures/{failureId}', {
          params: { path: { attemptId, failureId }, query: jobId ? { job_id: jobId } : {} },
        }),
      ),
    /** An attempt's newest turns and which hold raw output, without text. */
    rawOutput: (attemptId: string, signal?: AbortSignal) =>
      successfulData(
        client.GET('/api/v1/agent-sessions/{attemptId}/raw-output', {
          params: { path: { attemptId } },
          signal,
        }),
      ),
    /** One turn's redacted raw output, read only when the turn is shown. */
    rawOutputTurn: (attemptId: string, turn: string, signal?: AbortSignal) =>
      successfulData(
        client.GET('/api/v1/agent-sessions/{attemptId}/raw-output/{turn}', {
          params: { path: { attemptId, turn } },
          signal,
        }),
      ),
    checkProvider: (provider: AgentProviderId, body: ProviderCheckDto) =>
      successfulData(
        client.POST('/api/v1/agents/providers/{provider}/check', {
          params: { path: { provider } },
          body,
        }),
      ),
    readiness: (signal?: AbortSignal) =>
      successfulData(client.GET('/api/v1/agents/readiness', { signal })),
    settings: () => successfulData(client.GET('/api/v1/agent-settings')),
    saveSettings: (input: AgentSettingsUpdateDto) =>
      successfulData(client.PUT('/api/v1/agent-settings', { body: input })),
    /** One page of sessions: the newest without `before`, filtered and scoped as asked. */
    sessions: (query: AgentSessionQueryDto = {}) =>
      successfulData(client.GET('/api/v1/agent-sessions', { params: { query } })),
    /** Pauses or resumes one batch's agent sessions; pausing cancels nothing. */
    pause: (batchId: string, paused: boolean) =>
      successfulData(
        client.PUT('/api/v1/batches/{id}/agents/pause', {
          params: { path: { id: batchId } },
          body: { paused },
        }),
      ),
    /** Sends the batch's saved instructions to its sessions; finished ones are woken to apply them. */
    deliverInstructions: (batchId: string) =>
      successfulData(
        client.POST('/api/v1/batches/{id}/agents/instructions', {
          params: { path: { id: batchId } },
        }),
      ),
    /**
     * Each VM provider's sign-in status, read without the management key. `refresh` (Check again)
     * also starts a fresh Codex check; this answer still comes from the last one.
     */
    providerStatus: (options: { refresh?: boolean; credentials?: boolean } = {}) =>
      successfulData(
        client.GET('/api/v1/agents/provider-status', {
          params: {
            query: {
              refresh: options.refresh ? 'true' : undefined,
              credentials: options.credentials ? 'true' : undefined,
            },
          },
        }),
      ),
    codexHoldCommand: (input: CodexHoldCommandDto) =>
      successfulData(client.POST('/api/v1/agents/credentials/holds/codex', { body: input })),
    codexHoldStatus: (input: CodexHoldPollDto) =>
      successfulData(client.POST('/api/v1/agents/credentials/holds/codex/status', { body: input })),
    credentialHolds: () => successfulData(client.GET('/api/v1/agents/credentials/holds')),
    checkCredential: (input: CredentialCheckDto) =>
      successfulData(client.POST('/api/v1/agents/credentials/holds', { body: input })),
    releaseCredential: (input: CredentialReleaseDto) =>
      successfulData(client.POST('/api/v1/agents/credentials/holds/release', { body: input })),
    /** Whether a Claude token is saved, and the revision a save or remove must name. */
    claudeCredential: () => successfulData(client.GET('/api/v1/agents/credentials/claude')),
    /** Saves or removes the Claude token at a revision; a changed revision writes nothing. */
    changeClaudeCredential: (input: ClaudeCredentialChangeDto) =>
      successfulData(client.POST('/api/v1/agents/credentials/claude', { body: input })),
    /** Starts, cancels or ends a ChatGPT sign-in. */
    codexSignIn: (input: CodexSignInCommandDto) =>
      successfulData(client.POST('/api/v1/agents/credentials/codex', { body: input })),
    /** One sign-in status poll; it can complete or end the sign-in, so each has its own key. */
    codexSignInStatus: (input: CodexSignInPollDto) =>
      successfulData(client.POST('/api/v1/agents/credentials/codex/status', { body: input })),
    /** Each provider's latest session sign-in failure, from stored state; it probes nothing. */
    signInFailures: () => successfulData(client.GET('/api/v1/agents/sign-in-failures')),
    /** Each provider's model list for its current authentication, or the built-in list. */
    modelCatalog: () => successfulData(client.GET('/api/v1/agents/models')),
    /** Asks for a read; `invalidate` also marks the list as from an earlier sign-in. */
    refreshModelCatalog: (input: AgentModelCatalogRefreshDto) =>
      successfulData(client.POST('/api/v1/agents/models/refresh', { body: input })),
    /** Pauses or resumes every batch's agent sessions at once. */
    pauseAll: (paused: boolean) =>
      successfulData(client.PUT('/api/v1/agents/pause', { body: { paused } })),
  }
}
