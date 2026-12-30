import type { PoolClient } from 'pg'
import type { SessionCloseQuestionArgsDto } from '@invimport/contracts'
import { appendEvent } from '#/db/authority.ts'
import { storableText } from '#/db/storable-text.ts'
import {
  closeOwnQuestion,
  lockedQuestion,
  questionJob,
  type LockedQuestion,
} from '#/processing/questions/question-closures.service.ts'
import type { SessionPrincipal } from './capability.service.ts'
import { ToolRefusal } from './refusal.ts'
import { ok, validated, withSession } from './session-envelope.service.ts'
import type { SessionToolContext, SessionToolOutput } from './session-tool-context.ts'

function refuseClose(path: string, rule: string, reason: string): never {
  throw new ToolRefusal('validation_failed', reason, [{ path, rule, reason }])
}

function refuseNotOwn(): never {
  refuseClose('/question_id', 'not_allowed', 'Close only a question this session asked, by its ID.')
}

/** Refuses a question that isn't open, or that an earlier attempt asked, saying what became of it. */
function requireOpen(question: LockedQuestion, attemptId: string) {
  let reason: string | undefined
  if (question.state === 'answered') {
    reason = 'The operator answered this question; read the answer in your inbox.'
  } else if (question.replaced) {
    reason = 'That question was replaced by a later one.'
  } else if (question.state !== 'open' || question.attempt_id !== attemptId) {
    reason = 'That question is no longer open.'
  }
  if (reason) {
    refuseClose('/question_id', 'not_allowed', reason)
  }
}

/** The lot a group's session acts as: the one whose job asked the question. */
export async function questionLot(
  client: PoolClient,
  principal: SessionPrincipal,
  questionId: string,
) {
  if (!principal.group) {
    return undefined
  }
  const jobId = await questionJob(client, principal.batchId, questionId)
  return principal.lots?.find((member) => member.jobId === jobId)?.lotId ?? refuseNotOwn()
}

/** Closes the call's question, or returns how the session closed it before. */
export async function closeQuestion(
  client: PoolClient,
  principal: Pick<SessionPrincipal, 'jobId' | 'attemptId'>,
  call: SessionCloseQuestionArgsDto,
) {
  const question =
    (await lockedQuestion(client, call.question_id, principal.jobId)) ?? refuseNotOwn()
  if (question.closure && question.attempt_id === principal.attemptId) {
    return { closure: question.closure, closed: false }
  }
  requireOpen(question, principal.attemptId)
  return {
    closure: await closeOwnQuestion(client, call, question, principal.attemptId),
    closed: true,
  }
}

/** `close_question`: a session closes an open question it asked, saying why. */
export function closeQuestionTool(
  context: SessionToolContext,
  token: string,
  args: unknown,
): Promise<SessionToolOutput> {
  let call: SessionCloseQuestionArgsDto

  const lot = (principal: SessionPrincipal, client: PoolClient) => {
    call = validated<SessionCloseQuestionArgsDto>('SessionCloseQuestionArgs', args)
    if (call.note !== undefined && !storableText(call.note)) {
      refuseClose('/note', 'schema', 'Text must not hold NUL or unpaired surrogates.')
    }
    return questionLot(client, principal, call.question_id)
  }

  return withSession(context, token, { capture: true, lot }, async (client, principal, capture) => {
    const { closure, closed } = await closeQuestion(client, principal, call)
    if (closed) {
      await appendEvent(client, capture!.streamId, 'processing_changed', {
        batch_id: principal.batchId,
      })
    }
    return ok(client, principal, { id: call.question_id, closure })
  })
}
