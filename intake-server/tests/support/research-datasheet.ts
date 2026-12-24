import { randomUUID } from 'node:crypto'
import { matchOf, type StageFixture } from './stage-preparation.ts'

/** Each lot's representative Research attempt and its last message sequence. */
const researchAttempts = new Map<string, { id: string; sequence: number }>()

/**
 * A representative `research/1` of the lot's Research under its current outcome, naming a
 * datasheet: only the rows Review reads, written with constraint triggers off.
 */
export async function researchDatasheet(
  fixture: StageFixture,
  batchId: string,
  lotId: string,
  datasheet: Record<string, unknown>,
) {
  const lot = (await matchOf(fixture, batchId)).lots.find((item) => item.lot_id === lotId)!
  const client = await fixture.db.pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('SET LOCAL session_replication_role = replica')
    const attempt = researchAttempts.get(lotId) ?? { id: randomUUID(), sequence: 0 }
    attempt.sequence += 1
    researchAttempts.set(lotId, attempt)
    const ids = { attempt: attempt.id, message: randomUUID(), proposal: randomUUID() }
    const value = Buffer.from(
      JSON.stringify({ schema_version: 'research/1', subject_id: lotId, datasheet }),
    )
    await client.query(
      `INSERT INTO processing_message(id,attempt_id,sequence,envelope_bytes,envelope_digest,disposition)
     VALUES($1,$2,$3,'\\x7b7d',sha256('\\x7b7d'),'accepted')`,
      [ids.message, ids.attempt, attempt.sequence],
    )
    await client.query(
      'INSERT INTO processing_proposal(id,attempt_id,message_id,value_bytes,value_digest) VALUES($1,$2,$3,$4,sha256($4))',
      [ids.proposal, ids.attempt, ids.message, value],
    )
    await client.query(
      `INSERT INTO processing_proposal_match(proposal_id,lot_id,outcome_revision,identity_revision,binding)
     VALUES($1,$2,$3,$4,'{}')`,
      [ids.proposal, lotId, lot.outcome!.revision, lot.identity_revision],
    )
    await client.query('COMMIT')
  } finally {
    client.release()
  }
}
