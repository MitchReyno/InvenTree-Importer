import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { transaction } from '#/db/database.ts'
import { sealed } from '#/processing/model.ts'
import type { seedAuthority } from './database.ts'

/**
 * One queued job of a batch with one lot, and a proposal of it if given, as bare rows: a migration
 * test needs values this build's code no longer writes.
 */
export async function seedJobRows(
  { pool, identity }: { pool: Pool; identity: Awaited<ReturnType<typeof seedAuthority>> },
  job: { stage: string; profileId: string; manifest: object; proposal?: object },
) {
  const id = {
    source: randomUUID(),
    stream: randomUUID(),
    batch: randomUUID(),
    lot: randomUUID(),
    job: randomUUID(),
    attempt: randomUUID(),
    input: randomUUID(),
    command: randomUUID(),
  }
  const bytes = sealed(job.manifest)
  const delivery = await deliveryOf(pool, id.attempt)
  await transaction(pool, async (client) => {
    await client.query('INSERT INTO capture_source(id,namespace_key,created_by) VALUES($1,$2,$3)', [
      id.source,
      `native_batch:${id.source}`,
      identity.actor,
    ])
    await client.query('INSERT INTO ui_stream(id,stream_key) VALUES($1,$2)', [
      id.stream,
      `capture:${id.batch}`,
    ])
    await client.query(
      `INSERT INTO capture_batch(id,source_id,stream_id,actor_id,target_id,target_context_id,title,revision)
       VALUES($1,$2,$3,$4,$5,$6,'Earlier batch',1)`,
      [id.batch, id.source, id.stream, identity.actor, identity.target, identity.context],
    )
    await client.query(
      "INSERT INTO capture_subject(id,batch_id,kind,label) VALUES($1,$2,'lot','Earlier lot')",
      [id.lot, id.batch],
    )
    await client.query(
      'INSERT INTO capture_lot(id,batch_id,source_id,contribution_key) VALUES($1,$2,$3,$4)',
      [id.lot, id.batch, id.source, randomUUID()],
    )
    await client.query(
      'INSERT INTO processing_input(id,batch_id,capture_revision,manifest_bytes,manifest_digest) VALUES($1,$2,1,$3,$4)',
      [id.input, id.batch, bytes.bytes, bytes.digest],
    )
    await client.query(
      `INSERT INTO command(id,actor_id,target_id,target_context_id,kind,handler_version,payload_bytes,payload_digest${delivery.columns})
       VALUES($1,$2,$3,$4,'process','processing/5',$5,$6${delivery.values})`,
      [id.command, identity.actor, identity.target, identity.context, bytes.bytes, bytes.digest],
    )
    await client.query(
      "INSERT INTO processing_job(id,batch_id,subject_id,stage,current_attempt_id,state) VALUES($1,$2,$3,$4,$5,'queued')",
      // Examine's one job is the batch's.
      [id.job, id.batch, job.stage === 'examine' ? null : id.lot, job.stage, id.attempt],
    )
    await client.query(
      `INSERT INTO processing_attempt(id,batch_id,job_id,number,input_id,profile_id,command_id,channel_digest,state)
       VALUES($1,$2,$3,1,$4,$5,$6,$7,'queued')`,
      [id.attempt, id.batch, id.job, id.input, job.profileId, id.command, bytes.digest],
    )
    if (job.proposal) {
      const value = sealed(job.proposal)
      const message = randomUUID()
      await client.query(
        `INSERT INTO processing_message(id,attempt_id,sequence,envelope_bytes,envelope_digest,disposition)
         VALUES($1,$2,1,$3,$4,'accepted')`,
        [message, id.attempt, value.bytes, value.digest],
      )
      await client.query(
        `INSERT INTO processing_proposal(id,attempt_id,message_id,value_bytes,value_digest)
         VALUES($1,$2,$3,$4,$5)`,
        [randomUUID(), id.attempt, message, value.bytes, value.digest],
      )
    }
  })
}

/** What a database from before `0135_drop_command_delivery.sql` still requires of a command. */
async function deliveryOf(pool: Pool, attemptId: string) {
  const found = await pool.query(
    `SELECT 1 FROM information_schema.columns
     WHERE table_schema='public' AND table_name='command' AND column_name='workflow_id'`,
  )
  return found.rowCount
    ? {
        columns: ',workflow_id,queue_name',
        values: `,'processing:${attemptId}','bench-sessions'`,
      }
    : { columns: '', values: '' }
}
