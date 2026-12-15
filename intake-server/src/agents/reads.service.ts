import type { PoolClient } from 'pg'
import { selectResumeUnavailable, selectSessionStates } from './session/sessions.repository.ts'
import { selectSlotTurnChild } from './session/slots.repository.ts'
import {
  selectAcknowledgedMatchItems,
  selectAnswerDeliveries,
  selectPendingMatchItems,
} from './tools/inbox.repository.ts'

export function sessionStatesOf(client: PoolClient, attemptIds: string[]) {
  return selectSessionStates(client, attemptIds)
}

export function sessionsResumeUnavailable(client: PoolClient, attemptIds: string[]) {
  return selectResumeUnavailable(client, attemptIds)
}

export function slotTurnChild(client: PoolClient, attemptId: string) {
  return selectSlotTurnChild(client, attemptId)
}

export function answerInboxDeliveries(client: PoolClient, jobIds: readonly string[]) {
  return selectAnswerDeliveries(client, jobIds)
}

export function pendingMatchInboxItems(client: PoolClient, lineageId: string, lotId: string) {
  return selectPendingMatchItems(client, lineageId, lotId)
}

export function acknowledgedMatchInboxItems(
  client: PoolClient,
  lineageId: string,
  fromSeq: string,
  toSeq: string,
) {
  return selectAcknowledgedMatchItems(client, lineageId, fromSeq, toSeq)
}
