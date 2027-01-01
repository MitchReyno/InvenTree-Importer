import type { SessionStateDto } from '@invimport/contracts'
import type { PoolClient } from 'pg'

export function upsertResume(client: PoolClient, attemptId: string, sessionState: SessionStateDto) {
  return client.query(
    `INSERT INTO public.agent_session_resume(attempt_id,from_state) VALUES($1,$2)
     ON CONFLICT (attempt_id) DO UPDATE SET from_state=EXCLUDED.from_state`,
    [attemptId, sessionState],
  )
}

export function selectResumeState(client: PoolClient, attemptId: string) {
  return client.query<{ from_state: SessionStateDto }>(
    'SELECT from_state FROM public.agent_session_resume WHERE attempt_id=$1',
    [attemptId],
  )
}

export function deleteResume(client: PoolClient, attemptId: string) {
  return client.query('DELETE FROM public.agent_session_resume WHERE attempt_id=$1', [attemptId])
}
