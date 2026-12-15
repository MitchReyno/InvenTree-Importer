import type { SessionStateDto } from '@invimport/contracts'
import { and, eq, inArray, sql } from 'drizzle-orm'
import type { PoolClient } from 'pg'
import { agentSessions } from '#/agents/schema.ts'
import { executeDatabaseQuery, queryDatabase } from '#/db/database.ts'

type SessionRow = typeof agentSessions.$inferSelect
type SessionProgress = NonNullable<SessionRow['progress']>

export function updateSessionState(
  client: PoolClient,
  sessionState: SessionStateDto,
  stampQueued: boolean,
  countTurn: boolean,
  attemptId: string,
  expected: SessionStateDto[] | undefined,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(agentSessions)
      .set({
        sessionState,
        ...(stampQueued ? { queuedSince: sql`now()` } : {}),
        ...(countTurn ? { turnCount: sql`${agentSessions.turnCount}+1` } : {}),
      })
      .where(
        and(
          eq(agentSessions.attemptId, attemptId),
          expected ? inArray(agentSessions.sessionState, expected) : undefined,
        ),
      )
      .returning({ attemptId: agentSessions.attemptId }),
  )
}

export function lockSessionTurnCount(client: PoolClient, attemptId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ turnCount: agentSessions.turnCount })
      .from(agentSessions)
      .where(eq(agentSessions.attemptId, attemptId))
      .for('update'),
  )
}

export function updateStartupTimeouts(
  client: PoolClient,
  startupTimeouts: number,
  attemptId: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(agentSessions)
      .set({ startupTimeouts })
      .where(eq(agentSessions.attemptId, attemptId)),
  )
}

export function selectProviderSession(client: PoolClient, attemptId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        turnCount: agentSessions.turnCount,
        providerSessionId: agentSessions.nativeSessionId,
      })
      .from(agentSessions)
      .where(eq(agentSessions.attemptId, attemptId)),
  )
}

export function lockSessionSettlement(client: PoolClient, attemptId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({
        turnCount: agentSessions.turnCount,
        state: agentSessions.sessionState,
        startupTimeouts: agentSessions.startupTimeouts,
      })
      .from(agentSessions)
      .where(eq(agentSessions.attemptId, attemptId))
      .for('update'),
  )
}

export function updateSessionSettled(
  client: PoolClient,
  progress: SessionProgress,
  finishedAt: Date,
  startupTimeouts: number,
  attemptId: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(agentSessions)
      .set({ progress, finishedAt, startupTimeouts })
      .where(eq(agentSessions.attemptId, attemptId)),
  )
}

export function updateTurnCount(client: PoolClient, turnCount: bigint, attemptId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(agentSessions)
      .set({ turnCount })
      .where(eq(agentSessions.attemptId, attemptId)),
  )
}

export function lockSessionForTurn(client: PoolClient, attemptId: string) {
  return client.query<{
    session_state: SessionStateDto
    turn_count: string
    startup_timeouts: number
    native_session_id: string | null
  }>(
    `SELECT session_state, turn_count::text, startup_timeouts, native_session_id
           FROM public.agent_session WHERE attempt_id=$1 FOR UPDATE`,
    [attemptId],
  )
}

export function updateSentEffort(client: PoolClient, sentEffort: string, attemptId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(agentSessions)
      .set({ sentEffort })
      .where(eq(agentSessions.attemptId, attemptId))
      .returning({ attemptId: agentSessions.attemptId }),
  )
}

export function updateSessionProgress(
  client: PoolClient,
  changes: Partial<
    Pick<SessionRow, 'finishedAt' | 'startedAt' | 'progress' | 'nativeSessionId' | 'actualModel'>
  >,
  attemptId: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(agentSessions)
      .set(changes)
      .where(eq(agentSessions.attemptId, attemptId)),
  )
}

export function updateCapabilityIssued(
  client: PoolClient,
  capabilitySha256: Buffer,
  attemptId: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(agentSessions)
      .set({ capabilitySha256 })
      .where(and(eq(agentSessions.attemptId, attemptId), eq(agentSessions.sessionState, 'running')))
      .returning({ attemptId: agentSessions.attemptId }),
  )
}

export function updateCapabilityRevoked(client: PoolClient, attemptId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .update(agentSessions)
      .set({ capabilitySha256: null })
      .where(eq(agentSessions.attemptId, attemptId)),
  )
}

export function lockRunningSession(
  client: PoolClient,
  attemptId: string,
  capabilitySha256: Buffer,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ attemptId: agentSessions.attemptId })
      .from(agentSessions)
      .where(
        and(
          eq(agentSessions.attemptId, attemptId),
          eq(agentSessions.capabilitySha256, capabilitySha256),
          eq(agentSessions.sessionState, 'running'),
        ),
      )
      .for('update'),
  )
}

export function selectRunningSession(
  client: PoolClient,
  attemptId: string,
  capabilitySha256: Buffer,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ attemptId: agentSessions.attemptId })
      .from(agentSessions)
      .where(
        and(
          eq(agentSessions.attemptId, attemptId),
          eq(agentSessions.capabilitySha256, capabilitySha256),
          eq(agentSessions.sessionState, 'running'),
        ),
      ),
  )
}

export function lockSession(client: PoolClient, attemptId: string) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ attemptId: agentSessions.attemptId })
      .from(agentSessions)
      .where(eq(agentSessions.attemptId, attemptId))
      .for('update'),
  )
}

export function lockSessionRow(client: PoolClient, attemptId: string) {
  return client.query('SELECT 1 FROM public.agent_session WHERE attempt_id=$1 FOR UPDATE', [
    attemptId,
  ])
}

export function insertSession(client: PoolClient, attemptId: string) {
  return executeDatabaseQuery(queryDatabase(client).insert(agentSessions).values({ attemptId }))
}

export function insertLineageSession(
  client: PoolClient,
  attemptId: string,
  sessionState: SessionStateDto,
  sessionLineageId: string,
) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .insert(agentSessions)
      .values({ attemptId, sessionState, sessionLineageId }),
  )
}

export function selectSessionStates(client: PoolClient, attemptIds: string[]) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ attemptId: agentSessions.attemptId, state: agentSessions.sessionState })
      .from(agentSessions)
      .where(inArray(agentSessions.attemptId, attemptIds)),
  )
}

export function selectResumeUnavailable(client: PoolClient, attemptIds: string[]) {
  return executeDatabaseQuery(
    queryDatabase(client)
      .select({ attemptId: agentSessions.attemptId })
      .from(agentSessions)
      .where(
        and(
          inArray(agentSessions.attemptId, attemptIds),
          eq(agentSessions.sessionState, 'resume_unavailable'),
        ),
      ),
  )
}
