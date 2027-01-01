import { createHash, randomUUID } from 'node:crypto'
import { validate, type StageProposalDto } from '@invimport/contracts'
import type { PoolClient } from 'pg'
import { addProposal } from '#/processing/writes.service.ts'
import { matchOf } from './batch-routes.ts'
import type { ManualFixture } from './manual.ts'

/** Each lot's representative Research attempt and its last message sequence. */
const researchAttempts = new Map<string, { id: string; sequence: number }>()

async function mediaSource(client: PoolClient, file: { evidence: string; version: string }) {
  const { rows } = await client.query<{ sha256: string }>(
    "SELECT encode(blob_digest,'hex') AS sha256 FROM media_version WHERE id=$1",
    [file.version],
  )
  return {
    kind: 'media_version',
    evidence_id: file.evidence,
    version_id: file.version,
    sha256: rows[0]!.sha256,
  }
}

/**
 * A representative `research/1` of the lot's Research under its current outcome, naming a
 * datasheet: only the rows Review reads, written with constraint triggers off.
 */
export async function researchDatasheet(
  fixture: ManualFixture,
  batchId: string,
  lotId: string,
  datasheet: { url?: string; version?: { evidence: string; version: string } },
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
    const page = { kind: 'web_page', url: datasheet.url ?? 'https://maker.example/res' }
    const { url, version: file } = datasheet
    const research = {
      schema_version: 'research/1',
      subject_id: lotId,
      summary: 'Research looked for the datasheet.',
      sources: [page],
      relies_on: {
        fields: ['identity'],
        sources: [{ kind: 'observation_set', lot_id: lotId, version: '1' }],
      },
      datasheet: {
        ...(url ? { url } : {}),
        ...(file ? { version: await mediaSource(client, file) } : {}),
        sources: [page],
      },
    }
    validate('ResearchV1', research)
    const value = Buffer.from(JSON.stringify(research))
    await client.query(
      `INSERT INTO processing_message(id,attempt_id,sequence,envelope_bytes,envelope_digest,disposition)
     VALUES($1,$2,$3,'\\x7b7d',sha256('\\x7b7d'),'accepted')`,
      [ids.message, ids.attempt, attempt.sequence],
    )
    await addProposal(client, research as StageProposalDto, {
      id: ids.proposal,
      attemptId: ids.attempt,
      messageId: ids.message,
      valueBytes: value,
      valueDigest: createHash('sha256').update(value).digest(),
    })
    await client.query(
      `INSERT INTO processing_proposal_match(proposal_id,lot_id,outcome_revision,identity_revision,binding)
     VALUES($1,$2,$3,$4,public.processing_match_binding($2))`,
      [ids.proposal, lotId, lot.outcome!.revision, lot.identity_revision],
    )
    await client.query('COMMIT')
  } finally {
    client.release()
  }
}
