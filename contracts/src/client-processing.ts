import type {
  ProcessingStartDto,
  ProcessingCancellationDto,
  ProcessingAnswerDto,
} from './processing.ts'
import type {
  FlagResolutionDto,
  SessionInboxQueryDto,
  SessionInboxSubmissionDto,
  SessionReplacementDto,
} from './sessions.ts'
import type { MatchAnswerDto, MatchBatchAnswerDto, MatchCheckDto } from './match.ts'
import { successfulData } from './client-policy.ts'
import { typedClient, commandHeaders } from './client-runtime.ts'

/** Application commands only; private runner capabilities never enter the client. */
export function processingClient(
  baseUrl: string,
  csrfToken: string,
  transport: typeof fetch = fetch,
) {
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
    read: (id: string) =>
      successfulData(
        client.GET('/api/v1/batches/{id}/processing', {
          params: { path: { id } },
        }),
      ),

    /** Each asked field's question, worked out on this read. */
    fieldQuestions: (id: string) =>
      successfulData(
        client.GET('/api/v1/batches/{id}/field-questions', {
          params: { path: { id } },
        }),
      ),

    /** The problems and suggestions agents flagged on the batch's live lots, still open. */
    flags: (id: string) =>
      successfulData(
        client.GET('/api/v1/batches/{id}/flags', {
          params: { path: { id } },
        }),
      ),

    /** Resolves a problem, with a reason, or dismisses a suggestion. */
    resolveFlag: (id: string, flagId: string, input: FlagResolutionDto, key: string) =>
      successfulData(
        client.POST('/api/v1/batches/{id}/flags/{flagId}/resolution', {
          params: { path: { id, flagId } },
          body: input,
          headers: commandHeaders(key),
        }),
      ),

    start: (id: string, input: ProcessingStartDto, key: string) =>
      successfulData(
        client.POST('/api/v1/batches/{id}/processing', {
          params: { path: { id } },
          body: input,
          headers: commandHeaders(key),
        }),
      ),

    cancel: (id: string, jobId: string, input: ProcessingCancellationDto, key: string) =>
      successfulData(
        client.POST('/api/v1/batches/{id}/processing/{jobId}/cancellation', {
          params: { path: { id, jobId } },
          body: input,
          headers: commandHeaders(key),
        }),
      ),

    answer: (id: string, questionId: string, input: ProcessingAnswerDto, key: string) =>
      successfulData(
        client.POST('/api/v1/batches/{id}/questions/{questionId}/answers', {
          params: { path: { id, questionId } },
          body: input,
          headers: commandHeaders(key),
        }),
      ),

    /** The batch's Match step: each lot's search, outcome and questions. */
    match: (id: string) =>
      successfulData(
        client.GET('/api/v1/batches/{id}/match', {
          params: { path: { id } },
        }),
      ),

    answerMatch: (id: string, questionId: string, input: MatchAnswerDto, key: string) =>
      successfulData(
        client.POST('/api/v1/batches/{id}/match/questions/{questionId}/answers', {
          params: { path: { id, questionId } },
          body: input,
          headers: commandHeaders(key),
        }),
      ),

    /** Several exact matches answered at once, all or nothing. */
    answerMatches: (id: string, input: MatchBatchAnswerDto, key: string) =>
      successfulData(
        client.POST('/api/v1/batches/{id}/match/answers', {
          params: { path: { id } },
          body: input,
          headers: commandHeaders(key),
        }),
      ),

    /** Check InvenTree again for the lots named. */
    checkMatches: (id: string, input: MatchCheckDto, key: string) =>
      successfulData(
        client.POST('/api/v1/batches/{id}/match/checks', {
          params: { path: { id } },
          body: input,
          headers: commandHeaders(key),
        }),
      ),

    /** Decide again: asks a decided lot's match question afresh. */
    reopenMatch: (id: string, lotId: string, key: string) =>
      successfulData(
        client.POST('/api/v1/batches/{id}/match/lots/{lotId}/question', {
          params: { path: { id, lotId } },
          body: {},
          headers: commandHeaders(key),
        }),
      ),

    /** The newest recorded actions across the batch's sessions, with each job's latest status. */
    batchActivity: (id: string, limit?: number) =>
      successfulData(
        client.GET('/api/v1/batches/{id}/processing/activity', {
          params: {
            path: { id },
            ...(limit === undefined ? {} : { query: { limit: String(limit) } }),
          },
        }),
      ),

    /**
     * The newest page of a session's history, or the page older than `before`: every session of the
     * job's, or only `attemptId`'s.
     */
    history: (id: string, jobId: string, before?: string, attemptId?: string) =>
      successfulData(
        client.GET('/api/v1/batches/{id}/processing/{jobId}/history', {
          params: {
            path: { id, jobId },
            query: {
              ...(before === undefined ? {} : { before }),
              ...(attemptId === undefined ? {} : { attempt_id: attemptId }),
            },
          },
        }),
      ),

    /** The Images step's review: each lot's Images proposals and its confirmed images. */
    images: (id: string) =>
      successfulData(
        client.GET('/api/v1/batches/{id}/processing/images', {
          params: { path: { id } },
        }),
      ),

    /** The brief an attempt of the session started from. */
    brief: (id: string, jobId: string, attemptId: string) =>
      successfulData(
        client.GET('/api/v1/batches/{id}/processing/{jobId}/attempts/{attemptId}/brief', {
          params: { path: { id, jobId, attemptId } },
        }),
      ),

    replaceSession: (id: string, jobId: string, input: SessionReplacementDto, key: string) =>
      successfulData(
        client.POST('/api/v1/batches/{id}/processing/{jobId}/replacement', {
          params: { path: { id, jobId } },
          body: input,
          headers: commandHeaders(key),
        }),
      ),

    chat: (
      id: string,
      jobId: string,
      input: SessionInboxSubmissionDto,
      key: string,
      query: SessionInboxQueryDto = {},
    ) =>
      successfulData(
        client.POST('/api/v1/batches/{id}/processing/{jobId}/inbox', {
          params: { path: { id, jobId }, query },
          body: input,
          headers: commandHeaders(key),
        }),
      ),

    activity: () => successfulData(client.GET('/api/v1/processing-activity')),
  }
}
