import { randomUUID } from 'node:crypto'
import { eq, sql } from 'drizzle-orm'
import type { PoolClient } from 'pg'
import { assert, describe, test } from 'vitest'
import { queryDatabase, transaction } from '#/db/database.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { inputOf } from '#test/support/stage-sessions.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { notifyRevision } from '../currentness.service.ts'
import { identityFailuresSql } from '../inputs.repository.ts'
import { lotMayRunSql } from './held.repository.ts'
import { lotMayRun, type LotSessionWork } from './modes.service.ts'
import { decodeIdentity, readMatch } from './state.service.ts'
import { processingJobs } from '../schema.ts'

useSystemClock()

const parts = {
  'its identity current': true,
  'its identity stale': false,
  'an amendment resting on an identity of an older lot': false,
  'an amendment resting on a current proposal': true,
  'a stale match note': true,
}
const revisions = {
  'the same revision': true,
  'a newer revision': false,
  'a newer revision its own amendment made': true,
}
/** Whether what waits in the inbox moves the session to the row's revision. */
const items = {
  'no item': false,
  'a current item waiting': true,
  'an older item waiting': false,
  'a current item it acknowledged without applying': false,
}
/** Whether a `match` item can apply while Match is like this. */
const matches = {
  settled: true,
  'a search running': false,
  'a question open': false,
  'other identity work waiting': false,
}

type Source =
  | { kind: 'proposal'; proposal_id: string }
  | { kind: 'observation_set'; lot_id: string; version: string }

type Case = {
  part: keyof typeof parts
  revision: keyof typeof revisions
  item: keyof typeof items
  match: keyof typeof matches
}

const cases = (Object.keys(parts) as Case['part'][]).flatMap((part) =>
  (Object.keys(revisions) as Case['revision'][]).flatMap((revision) =>
    (Object.keys(items) as Case['item'][]).flatMap((item) =>
      (Object.keys(matches) as Case['match'][]).map((match) => ({ part, revision, item, match })),
    ),
  ),
)

describe('whether a lot may run', () => {
  test('the claim’s check and the queue scans’ SQL agree on every state of the lot', async (t) => {
    const batch = await formedBatch(t)
    const { fixture } = batch
    const lot = await batch.lot('led 0603 red')
    const [identity] = await batch.identities(lot.id)
    const research = (await batch.successors(lot.id)).find((row) => row.stage === 'research')!
    const { manifest } = await inputOf(fixture, research.attempt_id)
    const work: LotSessionWork = {
      lotId: lot.id,
      attemptId: research.attempt_id,
      lineageId: research.job_id,
      sealed: 'match' in manifest ? manifest.match : undefined,
    }

    /** A proposal of the lead's, resting on these sources and linked to them as a publish links it. */
    async function proposal(client: PoolClient, sources: Source[]) {
      const id = randomUUID()
      await client.query(
        `INSERT INTO processing_proposal(id,attempt_id,message_id,value_bytes,value_digest,relies_on)
         SELECT $1,attempt_id,$2,value_bytes,value_digest,$3::jsonb FROM processing_proposal WHERE id=$4`,
        [id, randomUUID(), JSON.stringify({ fields: ['identity'], sources }), identity.id],
      )
      for (const source of sources) {
        const set = source.kind === 'observation_set'
        await client.query(
          `INSERT INTO processing_proposal_link(proposal_id,relation,kind,source_id,version)
           VALUES($1,'relied',$2,$3,$4)`,
          [id, source.kind, set ? source.lot_id : source.proposal_id, set ? source.version : null],
        )
      }
      return id
    }

    async function stale(client: PoolClient, id: string) {
      await client.query(
        "INSERT INTO processing_proposal_stale(proposal_id,reason) VALUES($1,'source_superseded')",
        [id],
      )
    }

    async function arrange(client: PoolClient, { part, revision, item, match }: Case) {
      // States several writers reach together are written directly, without their triggers.
      await client.query('SET LOCAL session_replication_role=replica')
      const row = (await readMatch(client, lot.id))!
      const kept = decodeIdentity(row)
      if (part === 'its identity stale') {
        await stale(client, identity.id)
      }
      const olderLot = part === 'an amendment resting on an identity of an older lot'
      const other = part.startsWith('an amendment')
        ? await proposal(
            client,
            olderLot ? [{ kind: 'observation_set', lot_id: lot.id, version: '999' }] : [],
          )
        : undefined
      if (olderLot) {
        // Regrouped since, and nothing has recorded the identity as stale yet.
        await client.query(
          `INSERT INTO processing_identity_basis
           SELECT (jsonb_populate_record(b, jsonb_build_object('proposal_id',$1::uuid))).*
           FROM processing_identity_basis b WHERE b.proposal_id=$2`,
          [other, identity.id],
        )
      }
      const added = part.startsWith('a')
        ? await proposal(client, other ? [{ kind: 'proposal', proposal_id: other }] : [])
        : undefined
      if (part === 'a stale match note') {
        await stale(client, added!)
      }
      const identityNow = {
        ...kept,
        ...(other ? { amendments: [added] } : added ? { notes: [added] } : {}),
      }
      const now =
        revision === 'the same revision' ? row.identityRevision : row.identityRevision + 1n
      await client.query(
        `UPDATE processing_match SET identity_revision=$2, identity_bytes=convert_to($3,'UTF8'),
           search_generation=settled_generation+$4, state=$5 WHERE lot_id=$1`,
        [
          lot.id,
          now,
          JSON.stringify(identityNow),
          match === 'a search running' ? 1 : 0,
          match === 'a question open' ? 'question' : row.state,
        ],
      )
      for (const merged of [
        ...(revision === 'a newer revision its own amendment made' ? [true] : []),
        ...(match === 'other identity work waiting' ? [false] : []),
      ]) {
        const id = await proposal(client, [])
        await client.query(
          `INSERT INTO processing_identity_work(proposal_id,kind,lot_id,batch_id,lineage_id,attempt_id,base_revision,binding)
           VALUES($1,'amendment',$2,$3,$4,$5,$6,'{}')`,
          [id, lot.id, batch.batchId, work.lineageId, work.attemptId, row.identityRevision],
        )
        if (merged) {
          await client.query(
            "INSERT INTO processing_identity_work_settlement(proposal_id,outcome,identity_revision) VALUES($1,'merged',$2)",
            [id, now],
          )
        }
      }
      if (item !== 'no item') {
        await notifyRevision(
          client,
          work.lineageId,
          'match-item',
          {
            fields: ['identity'],
            reason: 'The lot’s mode.',
            changes: [
              {
                kind: 'match',
                lot_id: lot.id,
                from: null,
                to: row.outcomeRevision!.toString(),
                generation: row.settledGeneration.toString(),
                identity_revision: (item === 'an older item waiting' ? now + 7n : now).toString(),
                mode: { stage: 'research', mode: 'identify' },
              },
            ],
          },
          { origin: { by: 'app' }, briefRevision: '1' },
        )
      }
      if (item === 'a current item it acknowledged without applying') {
        await client.query(
          `INSERT INTO agent_session_cursor(session_lineage_id,acked_seq)
           SELECT $1,max(seq) FROM agent_session_inbox WHERE session_lineage_id=$1
           ON CONFLICT (session_lineage_id) DO UPDATE SET acked_seq=excluded.acked_seq`,
          [work.lineageId],
        )
      }
    }

    async function bySql(client: PoolClient) {
      const db = queryDatabase(client)
      const rows = await db
        .select({
          runs: sql<boolean>`${lotMayRunSql(db, sql.raw(identityFailuresSql('processing_job.subject_id')))}`,
        })
        .from(processingJobs)
        .where(eq(processingJobs.id, work.lineageId))
      return rows[0]!.runs
    }

    const wrong: Record<string, object> = {}
    const undo = new Error('undo')
    for (const now of cases) {
      const name = Object.values(now).join(', ')
      const runs =
        parts[now.part] && (revisions[now.revision] || (items[now.item] && matches[now.match]))
      await transaction(fixture.db.pool, async (client) => {
        await arrange(client, now)
        const seen = { check: await lotMayRun(client, work), scan: await bySql(client) }
        if (seen.check !== runs || seen.scan !== runs) {
          wrong[name] = { ...seen, runs }
        }
        throw undo
      }).catch((error: unknown) => {
        if (error !== undo) {
          throw error
        }
      })
    }
    assert.deepEqual(wrong, {})
  })
})
