import { useSystemClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { lotItemCount, type CaptureSnapshotDto } from '@invimport/contracts'
import { processingFixture } from '#test/support/processing.ts'
import { leadSession, oneStepAsk, seedPhoto } from '#test/support/sessions.ts'
import { transaction } from '#/db/database.ts'
import { devConfig } from '#/config.ts'
import { inboxProjection } from '#/inbox/projection.service.ts'
import { fieldQuestionMemory } from '#/processing/field-question-memory.ts'
import { grantManual } from '#/review/grants.ts'
import { editMedia } from '#/media/edit.service.ts'
import { grantMedia } from '#/media/grants.ts'
import { mediaSnapshot } from '#/media/read.service.ts'
import {
  proposeLot,
  recordLotEstimate,
  recordObservation,
  regroup,
  type LeadWriter,
} from '#/capture/evidence-observations.service.ts'

useSystemClock()

describe('evidence-observations', () => {
  type Fixture = Awaited<ReturnType<typeof processingFixture>>

  const region = (x: number, width = 100) => ({
    kind: 'pixels' as const,
    x,
    y: 10,
    width,
    height: 100,
    source_width: 768,
    source_height: 512,
  })
  const readings = (marking: string) => ({ markings: [marking], confidence: 'high' as const })

  async function withLead(
    run: (context: {
      fixture: Fixture
      batchId: string
      writer: LeadWriter
      photo: Awaited<ReturnType<typeof seedPhoto>>
      write: <T>(work: (client: import('pg').PoolClient) => Promise<T>) => Promise<T>
      read: () => Promise<CaptureSnapshotDto>
      edit: (change: Record<string, unknown>) => Promise<{ status: number; value: unknown }>
    }) => Promise<void>,
  ) {
    const fixture = await processingFixture()
    try {
      const capture = await fixture.seedCapture()
      const batchId = capture.batch.id
      const lead = await leadSession(fixture, capture)
      const photo = await seedPhoto(fixture, batchId, { width: 768, height: 512 })
      const writer: LeadWriter = { config: fixture.config, batchId, sessionId: lead.attempt }
      const read = async () =>
        (await fixture.http(`/batches/${batchId}`)).value as CaptureSnapshotDto
      await run({
        fixture,
        batchId,
        writer,
        photo,
        write: (work) => transaction(fixture.writer.pool, work),
        read,
        edit: async (change) => {
          const current = await read()
          return fixture.http(`/batches/${batchId}/edits`, {
            expected_revision: current.revision,
            change,
          })
        },
      })
    } finally {
      await fixture.dispose()
    }
  }

  test('one photo holds three observations, and a region outside the image is refused', async () => {
    await withLead(async ({ fixture, batchId, writer, photo, write, read }) => {
      const before = await read()
      await expect(
        write((client) =>
          recordObservation(client, writer, {
            base_revision: before.revision,
            evidence_version_id: photo.version,
            region: region(700),
            readings: readings('1N4148'),
          }),
        ),
      ).rejects.toThrow(/region_outside_source/)
      const ids: string[] = []
      let revision = before.revision
      for (const [x, marking] of [
        [0, '1N4148'],
        [200, '16.000 MHz'],
        [400, 'LED 5mm'],
      ] as const) {
        const result = await write((client) =>
          recordObservation(client, writer, {
            base_revision: revision,
            evidence_version_id: photo.version,
            region: region(x),
            readings: readings(marking),
          }),
        )
        assert.strictEqual(result.ok, true)
        assert.ok(result.ok && BigInt(result.revision) > BigInt(revision))
        revision = result.revision
        ids.push(result.ok ? result.id : '')
      }
      const after = await read()
      assert.strictEqual(after.evidence_observations.length, 3)
      assert.deepEqual(
        after.evidence_observations.map((row) => row.readings.markings[0]),
        ['1N4148', '16.000 MHz', 'LED 5mm'],
      )
      // Agent writes keep the batch's operator as actor and record the session.
      const revisions = await fixture.db.pool.query<{ actor_id: string; agent_session_id: string }>(
        'SELECT actor_id,agent_session_id FROM capture_revision WHERE batch_id=$1 AND revision>$2',
        [batchId, before.revision],
      )
      assert.strictEqual(revisions.rowCount, 3)
      for (const row of revisions.rows) {
        assert.strictEqual(row.actor_id, fixture.identity.actor)
        assert.strictEqual(row.agent_session_id, writer.sessionId)
      }
    })
  })

  test('lots group observations and their evidence links are derived from them', async () => {
    await withLead(async ({ fixture, batchId, writer, photo, write, read }) => {
      const back = await seedPhoto(fixture, batchId, { width: 768, height: 512 }, 'Back')
      const start = await read()
      const front = await write((client) =>
        recordObservation(client, writer, {
          base_revision: start.revision,
          evidence_version_id: photo.version,
          region: region(0),
          readings: readings('RC0603 10k'),
        }),
      )
      const rear = await write((client) =>
        recordObservation(client, writer, {
          base_revision: front.revision,
          evidence_version_id: back.version,
          region: region(0),
          readings: readings('Lot 2231'),
        }),
      )
      assert.ok(front.ok && rear.ok)
      const lot = await write((client) =>
        proposeLot(client, writer, {
          base_revision: rear.revision,
          label: '10k resistors',
          observation_ids: [front.id, rear.id],
          part: { label: 'RC0603FR-0710KL' },
        }),
      )
      assert.ok(lot.ok)
      const estimate = { value: '500', basis: 'label · same packet in two photos' }
      await write((client) => recordLotEstimate(client, writer, lot.id!, estimate))
      const snapshot = await read()
      const formed = snapshot.lots.find((row) => row.id === lot.id)!
      assert.strictEqual(formed.origin, 'agent')
      assert.strictEqual(formed.agent_session_id, writer.sessionId)
      assert.strictEqual(formed.estimated_quantity, '500')
      assert.deepEqual(formed.quantity, { mode: 'inherit' })
      assert.deepEqual([...formed.evidence_observation_ids!].sort(), [front.id, rear.id].sort())
      assert.ok(formed.part_subject_id)
      assert.deepInclude(formed, { retired: false, operator_edited: false, reexamine: false })
      // Nobody excluded it, which its brief tells from a lot the operator changed.
      assert.notProperty(formed, 'excluded')
      const own = snapshot.lots.find((row) => row.label === 'Packet A')!
      assert.deepInclude(own, {
        origin: 'operator',
        agent_session_id: null,
        retired: false,
        operator_edited: false,
        reexamine: false,
        evidence_observation_ids: [],
        observation_set_version: null,
      })
      assert.ok(own.formed_at)
      assert.notProperty(own, 'estimated_quantity')
      const media = await transaction(fixture.api.pool, (client) =>
        mediaSnapshot(client, fixture.config, batchId),
      )
      for (const evidenceId of [photo.evidence, back.evidence]) {
        assert.deepEqual(media.evidence.find((row) => row.id === evidenceId)!.linked_subject_ids, [
          lot.id,
        ])
      }
    })
  })

  test('an unrelated edit does not block forming, but a changed observation is stale', async () => {
    await withLead(async ({ writer, photo, write, read, edit }) => {
      const start = await read()
      const first = await write((client) =>
        recordObservation(client, writer, {
          base_revision: start.revision,
          evidence_version_id: photo.version,
          region: region(0),
          readings: readings('BC547'),
        }),
      )
      assert.ok(first.ok)
      const renamed = await edit({ kind: 'batch', title: 'Renamed by the operator' })
      assert.strictEqual(renamed.status, 200)
      const formed = await write((client) =>
        proposeLot(client, writer, {
          base_revision: first.revision,
          label: 'BC547 transistors',
          observation_ids: [first.id],
        }),
      )
      assert.ok(formed.ok)
      assert.ok(BigInt(formed.revision) > BigInt((renamed.value as { revision: string }).revision))

      const second = await write((client) =>
        recordObservation(client, writer, {
          base_revision: formed.revision,
          evidence_version_id: photo.version,
          region: region(300),
          readings: readings('BC557'),
        }),
      )
      assert.ok(second.ok)
      const adjusted = await edit({
        kind: 'observation',
        observation_id: second.id,
        evidence_version_id: photo.version,
        region: region(310, 90),
      })
      assert.strictEqual(adjusted.status, 200, JSON.stringify(adjusted.value))
      const lotsBefore = (await read()).lots.length
      const stale = await write((client) =>
        proposeLot(client, writer, {
          base_revision: second.revision,
          label: 'BC557 transistors',
          observation_ids: [second.id],
        }),
      )
      assert.strictEqual(stale.ok, false)
      // The conflict carries the observation's current state: edited by the operator, in no lot.
      assert.ok(!stale.ok)
      assert.deepEqual(
        stale.conflicts.find((c) => c.id === second.id),
        {
          kind: 'observation',
          id: second.id,
          reason: 'operator_edited',
          revision: (await read()).evidence_observations.find((o) => o.id === second.id)!.revision,
          lot_id: null,
          operator_edited: true,
        },
      )
      assert.strictEqual((await read()).lots.length, lotsBefore)
    })
  })

  test('edited lots and observations only receive suggestions, which the operator resolves', async () => {
    await withLead(async ({ writer, photo, write, read, edit }) => {
      const start = await read()
      const tape = await write((client) =>
        recordObservation(client, writer, {
          base_revision: start.revision,
          evidence_version_id: photo.version,
          region: region(0),
          readings: readings('LED 0603 red'),
        }),
      )
      assert.ok(tape.ok)
      const lot = await write((client) =>
        proposeLot(client, writer, {
          base_revision: tape.revision,
          label: 'Red LEDs',
          observation_ids: [tape.id],
        }),
      )
      assert.ok(lot.ok)
      assert.strictEqual(
        (await edit({ kind: 'lot', id: lot.id, label: 'Red LEDs (checked)' })).status,
        200,
      )
      const editedLot = (await read()).lots.find((row) => row.id === lot.id)!
      assert.strictEqual(editedLot.operator_edited, true)

      const current = await read()
      const back = await write((client) =>
        recordObservation(client, writer, {
          base_revision: current.revision,
          evidence_version_id: photo.version,
          region: region(300),
          readings: readings('Reel back'),
        }),
      )
      assert.ok(back.ok)
      const suggestion = await write((client) =>
        proposeLot(client, writer, {
          base_revision: back.revision,
          lot_id: lot.id,
          observation_ids: [back.id],
        }),
      )
      assert.ok(suggestion.ok && suggestion.suggested)
      let snapshot = await read()
      const unchanged = snapshot.lots.find((row) => row.id === lot.id)!
      assert.deepEqual(unchanged.evidence_observation_ids, [tape.id])
      assert.strictEqual(unchanged.observation_set_version, editedLot.observation_set_version)
      assert.deepEqual(
        snapshot.evidence_observations.find((row) => row.id === back.id)!.suggested_lot_ids,
        [lot.id],
      )
      const accepted = await edit({
        kind: 'observation_suggestion',
        observation_id: back.id,
        lot_id: lot.id,
        decision: 'accept',
      })
      assert.strictEqual(accepted.status, 200, JSON.stringify(accepted.value))
      snapshot = await read()
      assert.deepEqual(
        [...snapshot.lots.find((row) => row.id === lot.id)!.evidence_observation_ids!].sort(),
        [tape.id, back.id].sort(),
      )
      assert.strictEqual(
        snapshot.evidence_observations.find((row) => row.id === back.id)!.operator_edited,
        true,
      )

      // Revising an edited observation records a suggested superseding row instead.
      const revised = await write((client) =>
        recordObservation(client, writer, {
          base_revision: snapshot.revision,
          observation_id: back.id,
          evidence_version_id: photo.version,
          region: region(320),
          readings: readings('Reel back, lot 7'),
        }),
      )
      assert.ok(revised.ok && revised.suggested && revised.id !== back.id)
      snapshot = await read()
      const kept = snapshot.evidence_observations.find((row) => row.id === back.id)!
      assert.deepEqual(kept.readings, readings('Reel back'))
      assert.strictEqual(
        snapshot.evidence_observations.find((row) => row.id === revised.id)!
          .supersedes_observation_id,
        back.id,
      )
    })
  })

  test('an AI observation is revised in place, and regroup moves it between AI lots', async () => {
    await withLead(async ({ writer, photo, write, read }) => {
      const start = await read()
      const a = await write((client) =>
        recordObservation(client, writer, {
          base_revision: start.revision,
          evidence_version_id: photo.version,
          region: region(0),
          readings: readings('2N3904'),
        }),
      )
      assert.ok(a.ok)
      const revised = await write((client) =>
        recordObservation(client, writer, {
          base_revision: a.revision,
          observation_id: a.id,
          evidence_version_id: photo.version,
          region: region(5),
          readings: readings('2N3904 (date 2231)'),
          visible_count: 12,
        }),
      )
      assert.ok(revised.ok && revised.id === a.id && !revised.suggested)
      const first = await write((client) =>
        proposeLot(client, writer, {
          base_revision: revised.revision,
          label: 'One',
          observation_ids: [a.id],
        }),
      )
      const b = await write((client) =>
        recordObservation(client, writer, {
          base_revision: first.revision,
          evidence_version_id: photo.version,
          region: region(300),
          readings: readings('2N3906'),
        }),
      )
      assert.ok(first.ok && b.ok)
      const second = await write((client) =>
        proposeLot(client, writer, {
          base_revision: b.revision,
          label: 'Two',
          observation_ids: [b.id],
        }),
      )
      assert.ok(second.ok)
      const moved = await write((client) =>
        regroup(client, writer, {
          base_revision: second.revision,
          moves: [{ observation_id: a.id, to_lot_id: second.id }],
        }),
      )
      assert.ok(moved.ok && !moved.suggested)
      const snapshot = await read()
      assert.deepEqual(
        snapshot.lots.find((row) => row.id === first.id)!.evidence_observation_ids,
        [],
      )
      assert.deepEqual(
        [...snapshot.lots.find((row) => row.id === second.id)!.evidence_observation_ids!].sort(),
        [a.id, b.id].sort(),
      )
    })
  })

  test('an observation on a removed photo forms, extends and joins no lot until Undo', async () => {
    await withLead(async ({ fixture, batchId, writer, photo, write, read }) => {
      await grantMedia(fixture.db.pool, fixture.api.name, 'api')
      const other = await seedPhoto(fixture, batchId, { width: 768, height: 512 }, 'Back')
      const record = async (base: string, version: string) => {
        const recorded = await write((client) =>
          recordObservation(client, writer, {
            base_revision: base,
            evidence_version_id: version,
            region: region(0),
            readings: readings('2N3904'),
          }),
        )
        assert.ok(recorded.ok)
        return recorded
      }
      const gone = await record((await read()).revision, photo.version)
      const kept = await record(gone.revision, other.version)
      const lot = await write((client) =>
        proposeLot(client, writer, {
          base_revision: kept.revision,
          label: 'Transistors',
          observation_ids: [kept.id],
        }),
      )
      assert.ok(lot.ok)
      const review = async (kind: 'remove' | 'restore') => {
        const media = await fixture.db.pool.query<{ revision: string }>(
          'SELECT revision::text FROM media_batch WHERE batch_id=$1',
          [batchId],
        )
        await editMedia(fixture.api.pool, fixture.config, batchId, randomUUID(), {
          expected_revision: media.rows[0].revision,
          change: { kind, evidence_ids: [photo.evidence] },
        })
      }
      const base = { base_revision: lot.revision }
      const extend = () =>
        write((client) =>
          proposeLot(client, writer, {
            ...base,
            lot_id: lot.id,
            observation_ids: [kept.id, gone.id],
          }),
        )
      await review('remove')
      const before = await read()

      const refused = [
        await write((client) =>
          proposeLot(client, writer, {
            ...base,
            label: 'More transistors',
            observation_ids: [gone.id],
          }),
        ),
        await extend(),
        await write((client) =>
          regroup(client, writer, {
            ...base,
            moves: [{ observation_id: gone.id, to_lot_id: lot.id }],
          }),
        ),
      ]

      const conflict = {
        kind: 'observation' as const,
        id: gone.id,
        reason: 'missing' as const,
        revision: gone.revision,
      }
      for (const result of refused) {
        assert.deepEqual(result, {
          ok: false,
          error: 'stale',
          revision: lot.revision,
          conflicts: [conflict],
        })
      }
      assert.deepEqual((await read()).lots, before.lots)

      await review('restore')
      assert.strictEqual((await extend()).ok, true)
      const restored = (await read()).lots.find((row) => row.id === lot.id)!
      assert.strictEqual(restored.evidence_observation_ids.length, 2)
    })
  })

  test('the agent writer cannot set human-only values or touch edited rows, and the runner cannot write capture', async () => {
    await withLead(async ({ fixture, batchId, writer, photo, write, read, edit }) => {
      const start = await read()
      const tape = await write((client) =>
        recordObservation(client, writer, {
          base_revision: start.revision,
          evidence_version_id: photo.version,
          region: region(0),
          readings: readings('Crystal'),
        }),
      )
      assert.ok(tape.ok)
      const lot = await write((client) =>
        proposeLot(client, writer, {
          base_revision: tape.revision,
          label: 'Crystals',
          observation_ids: [tape.id],
        }),
      )
      assert.ok(lot.ok)
      const refused = async (pool: import('pg').Pool, sql: string, params: unknown[]) => {
        await expect(pool.query(sql, params)).rejects.toSatisfy(
          (value) =>
            ((error: { code?: string }) => ['42501', '23000'].includes(error.code ?? ''))(value) ===
            true,
        )
      }
      // Counted quantities and approval stay human: no selection insert.
      await refused(
        fixture.writer.pool,
        `INSERT INTO capture_selection(id,batch_id,subject_id,field,version,value,actor_id)
       VALUES(gen_random_uuid(),$1,$2,'quantity',99,'{"mode":"set","value":"50"}',$3)`,
        [batchId, lot.id, fixture.identity.actor],
      )
      await refused(
        fixture.writer.pool,
        'UPDATE capture_lot SET operator_edited=true WHERE id=$1',
        [lot.id],
      )
      await refused(
        fixture.writer.pool,
        'UPDATE processing_proposal SET value_digest=value_digest WHERE false',
        [],
      )
      assert.strictEqual(
        (await edit({ kind: 'lot', id: lot.id, label: 'Crystals (checked)' })).status,
        200,
      )
      await refused(fixture.writer.pool, "UPDATE capture_lot SET quantity_basis='x' WHERE id=$1", [
        lot.id,
      ])
      await refused(
        fixture.runner.pool,
        `INSERT INTO capture_evidence_observation(id,batch_id,evidence_version_id,region,readings,origin,revision)
       VALUES(gen_random_uuid(),$1,$2,'{"kind":"lines","from_line":1,"to_line":1}','{"markings":[]}','operator',1)`,
        [batchId, photo.version],
      )
      // Agent principals rename only their own subjects, attribute revisions to a session under
      // the batch actor, queue only processing, and cannot relink an edited observation.
      const packet = (await read()).lots.find((lot) => lot.label === 'Packet A')!
      await refused(fixture.writer.pool, "UPDATE capture_subject SET label='Renamed' WHERE id=$1", [
        packet.id,
      ])
      await refused(
        fixture.writer.pool,
        "INSERT INTO capture_subject(batch_id,id,kind,label) VALUES($1,gen_random_uuid(),'part','Unattributed')",
        [batchId],
      )
      await refused(
        fixture.writer.pool,
        `INSERT INTO capture_revision(batch_id,revision,actor_id,command_bytes,command_digest)
       VALUES($1,999,$2,'\\x7b7d',decode(repeat('00',32),'hex'))`,
        [batchId, fixture.identity.actor],
      )
      await refused(
        fixture.writer.pool,
        `INSERT INTO capture_revision(batch_id,revision,actor_id,agent_session_id,command_bytes,command_digest)
       VALUES($1,999,gen_random_uuid(),$2,'\\x7b7d',decode(repeat('00',32),'hex'))`,
        [batchId, writer.sessionId],
      )
      await refused(
        fixture.writer.pool,
        `INSERT INTO command(id,actor_id,target_id,target_context_id,kind,handler_version,workflow_id,queue_name,payload_bytes,payload_digest)
       VALUES(gen_random_uuid(),$1,$2,$3,'apply','x','x','x','\\x7b7d',decode(repeat('00',32),'hex'))`,
        [fixture.identity.actor, fixture.identity.target, fixture.identity.context],
      )
      await fixture.db.pool.query(
        'UPDATE capture_evidence_observation SET operator_edited=true WHERE id=$1',
        [tape.id],
      )
      await refused(
        fixture.writer.pool,
        'DELETE FROM capture_lot_evidence_observation WHERE evidence_observation_id=$1',
        [tape.id],
      )
      // Readers that serve media links can see the new tables.
      for (const pool of [fixture.runner.pool, fixture.api.pool]) {
        await pool.query('SELECT count(*) FROM capture_lot_evidence_observation')
      }
    })
  })

  test('lot-forming tools are for the lead session only, and their writes reach its history', async () => {
    const { Client, StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client')
    const { startSessionToolServer } = await import('#/agents/tools/server.ts')
    const { issueSessionCapability } = await import('#/agents/tools/capability.service.ts')
    const { lotSession } = await import('#test/support/sessions.ts')
    const fixture = await processingFixture()
    const server = await startSessionToolServer({
      pool: fixture.runner.pool,
      writerPool: fixture.writer.pool,
      config: fixture.config,
      statusIntervalMs: 60_000,
    })
    const connect = async (token: string) => {
      const client = new Client({ name: 'lead-tools-test', version: '1' })
      await client.connect(
        new StreamableHTTPClientTransport(new URL(server.url), {
          requestInit: { headers: { Authorization: `Bearer ${token}` } },
        }),
      )
      return client
    }
    try {
      const capture = await fixture.seedCapture()
      const lead = await leadSession(fixture, capture)
      const lot = await lotSession(fixture, capture, capture.packetA)
      const photo = await seedPhoto(fixture, capture.batch.id, { width: 768, height: 512 })
      const undelivered = await seedPhoto(
        fixture,
        capture.batch.id,
        { width: 768, height: 512 },
        'Not sent',
      )
      // The photo reaches the lead as new evidence; the second one never does.
      await fixture.db.pool.query(
        `INSERT INTO agent_session_inbox(id,session_lineage_id,seq,kind,payload,idempotency_key)
       VALUES(gen_random_uuid(),$1,1,'evidence',$2,$3)`,
        [lead.job, { evidence_id: photo.evidence, version_id: photo.version }, photo.version],
      )
      const issue = (attemptId: string) =>
        transaction(fixture.runner.pool, (client) => issueSessionCapability(client, attemptId))
      const args = {
        base_revision: capture.batch.revision,
        evidence_version_id: photo.version,
        region: region(0),
        readings: readings('1N4007'),
      }
      const lotToken = await issue(lot.attempt)
      const lotClient = await connect(lotToken)
      try {
        const names = (await lotClient.listTools()).tools.map((tool) => tool.name)
        assert.ok(!names.includes('record_observation') && !names.includes('propose_lot'))
      } finally {
        await lotClient.close()
      }
      // The handler refuses on its own as well, whatever a client sends.
      const { sessionTools } = await import('#/agents/tools/handlers.service.ts')
      const handlers = sessionTools({
        pool: fixture.runner.pool,
        writerPool: fixture.writer.pool,
        config: fixture.config,
        statusIntervalMs: 60_000,
        imageBudget: new Map(),
      })
      const refused = (await handlers.record_observation(lotToken, args)).result
      assert.deepEqual([refused.ok, !refused.ok && refused.error], [false, 'tool_not_allowed'])
      const leadClient = await connect(await issue(lead.attempt))
      try {
        const recorded = (
          await leadClient.callTool({ name: 'record_observation', arguments: args })
        ).structuredContent as { ok: boolean; id: string; revision: string }
        assert.strictEqual(recorded.ok, true)
        assert.ok(BigInt(recorded.revision) > BigInt(capture.batch.revision))
        const outside = (
          await leadClient.callTool({
            name: 'record_observation',
            arguments: { ...args, base_revision: recorded.revision, region: region(700) },
          })
        ).structuredContent as { ok: boolean; error?: string }
        assert.deepEqual([outside.ok, outside.error], [false, 'validation_failed'])
        const notSent = (
          await leadClient.callTool({
            name: 'record_observation',
            arguments: {
              ...args,
              base_revision: recorded.revision,
              evidence_version_id: undelivered.version,
            },
          })
        ).structuredContent as { ok: boolean; error?: string }
        assert.deepEqual([notSent.ok, notSent.error], [false, 'source_not_delivered'])
        const outbox = await fixture.db.pool.query<{
          kind: string
          payload: { evidence_observation_id: string }
        }>('SELECT kind,payload FROM agent_session_outbox WHERE session_id=$1', [lead.attempt])
        assert.deepEqual(
          outbox.rows.map((row) => [row.kind, row.payload.evidence_observation_id]),
          [['observation', recorded.id]],
        )
      } finally {
        await leadClient.close()
      }
    } finally {
      await server.close()
      await fixture.dispose()
    }
  })

  test('an operator split and merge carry observations, and the lead session then only suggests', async () => {
    await withLead(async ({ fixture, batchId, writer, photo, write, read }) => {
      const start = await read()
      const one = await write((client) =>
        recordObservation(client, writer, {
          base_revision: start.revision,
          evidence_version_id: photo.version,
          region: region(0),
          readings: readings('22pF'),
        }),
      )
      assert.ok(one.ok)
      const two = await write((client) =>
        recordObservation(client, writer, {
          base_revision: one.revision,
          evidence_version_id: photo.version,
          region: region(300),
          readings: readings('100nF'),
        }),
      )
      assert.ok(two.ok)
      const lot = await write((client) =>
        proposeLot(client, writer, {
          base_revision: two.revision,
          label: 'Capacitors',
          observation_ids: [one.id, two.id],
        }),
      )
      assert.ok(lot.ok)
      // The processing fixture serves no operator-review routes, so call the repository itself.
      const { operatorReviewService } = await import('#/operator-review/operator-review.service.ts')
      const { grantManual } = await import('#/review/grants.ts')
      await grantManual(fixture.db.pool, fixture.api.name, 'api')
      const restructure = async (change: Record<string, unknown>) => {
        try {
          const value = await operatorReviewService(fixture.api.pool, fixture.config).restructure(
            batchId,
            randomUUID(),
            { expected_revision: (await read()).revision, preview: false, change } as never,
          )
          return { status: 200, value }
        } catch (error) {
          return { status: 500, value: String(error) }
        }
      }
      const split = await restructure({
        kind: 'split_lot',
        lot_id: lot.id,
        children: [
          { label: '22pF', quantity: '10', observation_ids: [one.id] },
          { label: '100nF', quantity: '20', observation_ids: [two.id] },
        ],
      })
      assert.strictEqual(split.status, 200, JSON.stringify(split.value))
      let snapshot = await read()
      const child = (label: string) =>
        snapshot.lots.find((row) => row.label === label && !row.retired)!
      assert.deepEqual(child('22pF').evidence_observation_ids, [one.id])
      assert.deepEqual(child('100nF').evidence_observation_ids, [two.id])

      const moved = await write((client) =>
        regroup(client, writer, {
          base_revision: snapshot.revision,
          moves: [{ observation_id: one.id, to_lot_id: child('100nF').id }],
        }),
      )
      assert.ok(moved.ok && moved.suggested)
      snapshot = await read()
      assert.deepEqual(child('22pF').evidence_observation_ids, [one.id])

      const merged = await restructure({
        kind: 'merge_lots',
        lot_ids: [child('22pF').id, child('100nF').id],
        label: 'All capacitors',
        quantity: '30',
        part_subject_id: null,
        confirm_same_physical_contribution: true,
      })
      assert.strictEqual(merged.status, 200, JSON.stringify(merged.value))
      snapshot = await read()
      assert.deepEqual(
        [...child('All capacitors').evidence_observation_ids!].sort(),
        [one.id, two.id].sort(),
      )
    })
  })

  test('the observation migration upgrades a database already at the session migration', async () => {
    const { readdir, readFile } = await import('node:fs/promises')
    const { createHash } = await import('node:crypto')
    const { isolatedDatabase } = await import('#test/support/database.ts')
    const { migrate } = await import('#/operations/migrate.service.ts')
    const db = await isolatedDatabase({ migrate: false })
    try {
      const directory = new URL('../../migrations/', import.meta.url)
      const names = (await readdir(directory))
        .filter((name) => /^\d{4}_[a-z_]+\.sql$/.test(name))
        .sort()
      const target = names.indexOf('0019_evidence_observations.sql')
      assert.ok(target > 0)
      await transaction(db.pool, async (client) => {
        await client.query(
          'CREATE TABLE schema_migration (name text PRIMARY KEY, sha256 text NOT NULL)',
        )
        for (const name of names.slice(0, target)) {
          const sql = await readFile(new URL(name, directory), 'utf8')
          await client.query(sql)
          await client.query('INSERT INTO schema_migration VALUES ($1,$2)', [
            name,
            createHash('sha256').update(sql).digest('hex'),
          ])
        }
      })
      await migrate(db.pool)
      const applied = await db.pool.query<{ name: string }>(
        "SELECT name FROM schema_migration WHERE name='0019_evidence_observations.sql'",
      )
      assert.strictEqual(applied.rowCount, 1)
      const columns = await db.pool.query<{ column_name: string; column_default: string | null }>(
        `SELECT column_name,column_default FROM information_schema.columns
       WHERE table_name='capture_lot' AND column_name IN ('origin','operator_edited','changed_revision')
       ORDER BY column_name`,
      )
      assert.deepEqual(
        columns.rows.map((row) => row.column_name),
        ['changed_revision', 'operator_edited', 'origin'],
      )
      // A second run is a no-op.
      await migrate(db.pool)
    } finally {
      await db.dispose()
    }
  })

  test('operator moves, bulk edits and splits mark lots edited, so the lead session only suggests', async () => {
    await withLead(async ({ fixture, batchId, writer, photo, write, read }) => {
      const { operatorReviewService } = await import('#/operator-review/operator-review.service.ts')
      const { grantManual } = await import('#/review/grants.ts')
      await grantManual(fixture.db.pool, fixture.api.name, 'api')
      const operator = operatorReviewService(fixture.api.pool, fixture.config)
      const observe = async (x: number, marking: string) => {
        const base = (await read()).revision
        const result = await write((client) =>
          recordObservation(client, writer, {
            base_revision: base,
            evidence_version_id: photo.version,
            region: region(x, 50),
            readings: readings(marking),
          }),
        )
        assert.ok(result.ok)
        return result.id
      }
      const form = async (label: string, ids: string[]) => {
        const base = (await read()).revision
        const result = await write((client) =>
          proposeLot(client, writer, { base_revision: base, label, observation_ids: ids }),
        )
        assert.ok(result.ok)
        return result.id
      }
      const moved = await form('Moved', [await observe(0, 'A')])
      const bulk = await form('Bulk', [await observe(100, 'B')])
      const split = await form('Split', [await observe(200, 'C')])
      await operator.restructure(batchId, randomUUID(), {
        expected_revision: (await read()).revision,
        preview: false,
        change: {
          kind: 'move_lots',
          lot_ids: [moved],
          destination: { kind: 'new', label: 'Operator Part' },
        },
      } as never)
      await operator.bulkEdit(batchId, randomUUID(), {
        expected_revision: (await read()).revision,
        lot_ids: [bulk],
        change: { quantity: { mode: 'set', value: '9' } },
      } as never)
      await operator.restructure(batchId, randomUUID(), {
        expected_revision: (await read()).revision,
        preview: false,
        change: {
          kind: 'split_lot',
          lot_id: split,
          children: [
            { label: 'Split 1', quantity: '1' },
            { label: 'Split 2', quantity: '1' },
          ],
        },
      } as never)
      const snapshot = await read()
      for (const id of [moved, bulk, split]) {
        assert.strictEqual(snapshot.lots.find((lot) => lot.id === id)!.operator_edited, true, id)
      }
      // A Part change aimed at the moved lot changes nothing, and an observation left on the split
      // parent can only be suggested elsewhere.
      const again = await write((client) =>
        proposeLot(client, writer, {
          base_revision: snapshot.revision,
          lot_id: moved,
          observation_ids: snapshot.lots.find((lot) => lot.id === moved)!.evidence_observation_ids,
          part: { label: 'Agent Part' },
        }),
      )
      assert.ok(again.ok && again.suggested)
      // Its observations are already there, so the history records no change to the lot.
      assert.strictEqual(again.lotOutcome, 'unchanged')
      const movedPart = snapshot.lots.find((lot) => lot.id === moved)!.part_subject_id
      assert.strictEqual(
        (await read()).lots.find((lot) => lot.id === moved)!.part_subject_id,
        movedPart,
      )
      const leftover = snapshot.lots.find((lot) => lot.id === split)!.evidence_observation_ids[0]
      const relinked = await write((client) =>
        regroup(client, writer, {
          base_revision: snapshot.revision,
          moves: [{ observation_id: leftover, to_lot_id: bulk }],
        }),
      )
      assert.ok(relinked.ok && relinked.suggested)
      assert.deepEqual(
        (await read()).lots.find((lot) => lot.id === split)!.evidence_observation_ids,
        [leftover],
      )
    })
  })

  test('agent writes stop at the batch observation limit with a capacity refusal', async () => {
    await withLead(async ({ fixture, batchId, writer, photo, write }) => {
      // Fill to the limit directly; the next agent observation is refused and nothing changes.
      await fixture.db.pool.query(
        `INSERT INTO capture_evidence_observation(id,batch_id,evidence_version_id,region,readings,origin,agent_session_id,revision)
       SELECT gen_random_uuid(),$1,$2,'{"kind":"lines","from_line":1,"to_line":1}','{"markings":[]}','agent',$3,1
       FROM generate_series(1,1000)`,
        [batchId, photo.version, writer.sessionId],
      )
      // That many already overflows the snapshot, so read the revision from the table.
      const revision = async () =>
        (
          await fixture.db.pool.query<{ revision: string }>(
            'SELECT revision::text AS revision FROM capture_batch WHERE id=$1',
            [batchId],
          )
        ).rows[0].revision
      const before = await revision()
      await expect(
        write((client) =>
          recordObservation(client, writer, {
            base_revision: before,
            evidence_version_id: photo.version,
            region: region(0),
            readings: readings('One too many'),
          }),
        ),
      ).rejects.toThrow(/capture_capacity/)
      assert.strictEqual(await revision(), before)
    })
  })

  test('an agent write that would overflow the snapshot is refused and changes nothing', async () => {
    await withLead(async ({ fixture, batchId, writer, photo, write, read }) => {
      // Long readings fill the snapshot well before the observation count limit.
      const text = 'x'.repeat(2000)
      await fixture.db.pool.query(
        `INSERT INTO capture_evidence_observation(id,batch_id,evidence_version_id,region,readings,origin,agent_session_id,revision)
       SELECT gen_random_uuid(),$1,$2,'{"kind":"lines","from_line":1,"to_line":1}',jsonb_build_object('markings','[]'::jsonb,'text',$4::text),'agent',$3,1
       FROM generate_series(1,80)`,
        [batchId, photo.version, writer.sessionId, text],
      )
      const before = await read()
      assert.ok(before.revision)
      let refused = false
      for (let n = 0; n < 40 && !refused; n += 1) {
        const base = (await read()).revision
        try {
          await write((client) =>
            recordObservation(client, writer, {
              base_revision: base,
              evidence_version_id: photo.version,
              region: region(0),
              readings: { markings: ['y'], text, confidence: 'high' },
            }),
          )
        } catch (error) {
          assert.match(String(error), /capture_capacity/)
          refused = true
        }
      }
      assert.ok(refused)
      // The batch is still readable after the refusal.
      assert.ok((await read()).revision)
    })
  })

  test('an unexpected tool failure answers with tool_failed instead of leaving the call hanging', async () => {
    const { Client, StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client')
    const { startSessionToolServer } = await import('#/agents/tools/server.ts')
    const { issueSessionCapability } = await import('#/agents/tools/capability.service.ts')
    const { database } = await import('#/db/database.ts')
    const fixture = await processingFixture()
    // A writer pool that is already closed makes every lot-forming call throw.
    const broken = database(fixture.writer.url)
    await broken.close()
    const server = await startSessionToolServer({
      pool: fixture.runner.pool,
      writerPool: broken.pool,
      config: fixture.config,
      statusIntervalMs: 60_000,
    })
    try {
      const capture = await fixture.seedCapture()
      const lead = await leadSession(fixture, capture)
      const token = await transaction(fixture.runner.pool, (client) =>
        issueSessionCapability(client, lead.attempt),
      )
      const client = new Client({ name: 'tool-failed-test', version: '1' })
      await client.connect(
        new StreamableHTTPClientTransport(new URL(server.url), {
          requestInit: { headers: { Authorization: `Bearer ${token}` } },
        }),
      )
      try {
        const result = (
          await client.callTool({
            name: 'regroup',
            arguments: {
              base_revision: capture.batch.revision,
              moves: [{ observation_id: randomUUID(), to_lot_id: randomUUID() }],
            },
          })
        ).structuredContent as { ok: boolean; error?: string }
        assert.deepEqual([result.ok, result.error], [false, 'tool_failed'])
      } finally {
        await client.close()
      }
    } finally {
      await server.close()
      await fixture.dispose()
    }
  })

  test('extending a lot with a new Part stops at the subject limit', async () => {
    await withLead(async ({ fixture, batchId, writer, photo, write, read }) => {
      const observe = async (x: number, marking: string) => {
        const base = (await read()).revision
        const result = await write((client) =>
          recordObservation(client, writer, {
            base_revision: base,
            evidence_version_id: photo.version,
            region: region(x, 50),
            readings: readings(marking),
          }),
        )
        assert.ok(result.ok)
        return result.id
      }
      const first = await observe(0, 'A')
      const base = (await read()).revision
      const lot = await write((client) =>
        proposeLot(client, writer, {
          base_revision: base,
          label: 'A lot',
          observation_ids: [first],
        }),
      )
      assert.ok(lot.ok)
      // Fill the batch to 100 subjects with Parts.
      const count = Number(
        (
          await fixture.db.pool.query('SELECT count(*) FROM capture_subject WHERE batch_id=$1', [
            batchId,
          ])
        ).rows[0].count,
      )
      await fixture.db.pool.query(
        `WITH ids AS (SELECT gen_random_uuid() AS id FROM generate_series(1,$2::int)),
         s AS (INSERT INTO capture_subject(batch_id,id,kind,label) SELECT $1,id,'part','Filler' FROM ids RETURNING id)
       INSERT INTO capture_part(batch_id,id) SELECT $1,id FROM s`,
        [batchId, 100 - count],
      )
      const second = await observe(100, 'A again')
      const full = (await read()).revision
      await expect(
        write((client) =>
          proposeLot(client, writer, {
            base_revision: full,
            lot_id: lot.id,
            observation_ids: [second],
            part: { label: 'One more Part' },
          }),
        ),
      ).rejects.toThrow(/capture_capacity/)
    })
  })

  test('a lead session asks about the whole batch, and the clarification answer becomes a batch note', async () => {
    const { Client, StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client')
    const { startSessionToolServer } = await import('#/agents/tools/server.ts')
    const { issueSessionCapability } = await import('#/agents/tools/capability.service.ts')
    const { sealed } = await import('#/processing/model.ts')
    const fixture = await processingFixture()
    const server = await startSessionToolServer({
      pool: fixture.runner.pool,
      writerPool: fixture.writer.pool,
      config: fixture.config,
      statusIntervalMs: 60_000,
    })
    try {
      const capture = await fixture.seedCapture()
      const lead = await leadSession(fixture, capture)
      const token = await transaction(fixture.runner.pool, (client) =>
        issueSessionCapability(client, lead.attempt),
      )
      const client = new Client({ name: 'lead-question-test', version: '1' })
      await client.connect(
        new StreamableHTTPClientTransport(new URL(server.url), {
          requestInit: { headers: { Authorization: `Bearer ${token}` } },
        }),
      )
      let questionId = ''
      try {
        const ask = (args: Record<string, unknown>) =>
          client
            .callTool({ name: 'ask', arguments: args })
            .then((r) => r.structuredContent as { ok: boolean; id?: string; error?: string })
        // A number is a lot's quantity, so a whole-batch question can't ask for one.
        const quantity = await ask(
          oneStepAsk({
            kind: 'quantity',
            subject_id: null,
            prompt: 'How many in total?',
            reason: 'Testing.',
            fields: ['quantity'],
            assumption: 'None.',
          }),
        )
        assert.deepEqual([quantity.ok, quantity.error], [false, 'validation_failed'])
        const asked = await ask(
          oneStepAsk({
            kind: 'clarification',
            subject_id: null,
            prompt: 'Are these all from one order?',
            reason: 'Two invoices are in the photos.',
            fields: ['identity'],
            assumption: 'Treating them as one order.',
          }),
        )
        assert.strictEqual(asked.ok, true)
        questionId = asked.id!
      } finally {
        await client.close()
      }
      const processing = (await fixture.http(`/batches/${capture.batch.id}/processing`)).value as {
        jobs: { stage: string; questions: { id: string; subject_id: string | null }[] }[]
      }
      const question = processing.jobs.find((job) => job.stage === 'examine')!.questions[0]
      assert.deepEqual([question.id, question.subject_id], [questionId, null])
      const batch = (await fixture.http(`/batches/${capture.batch.id}`)).value as {
        revision: string
      }
      const manifest = (
        await fixture.db.pool.query<{ manifest_bytes: Buffer }>(
          'SELECT i.manifest_bytes FROM processing_input i JOIN processing_attempt a ON a.input_id=i.id WHERE a.id=$1',
          [lead.attempt],
        )
      ).rows[0].manifest_bytes
      const answered = await fixture.http(
        `/batches/${capture.batch.id}/questions/${questionId}/answers`,
        {
          schema_version: 'bench-intake-answer/2',
          expected_question_revision: '1',
          expected_capture_revision: batch.revision,
          attempt_id: lead.attempt,
          input_sha256: sealed(JSON.parse(manifest.toString('utf8'))).digest.toString('hex'),
          steps: [{ step_id: 'answer', value: { kind: 'text', text: 'Yes, one order.' } }],
        },
      )
      assert.strictEqual(answered.status, 200, JSON.stringify(answered.value))
      const notes = (
        (await fixture.http(`/batches/${capture.batch.id}`)).value as {
          notes: { subject_id: string | null; text: string }[]
        }
      ).notes
      assert.ok(
        notes.some(
          (note) =>
            note.subject_id === null &&
            note.text === 'Are these all from one order? — Yes, one order.',
        ),
      )
    } finally {
      await server.close()
      await fixture.dispose()
    }
  })

  test('a split drops suggestions aimed at the lot it retires', async () => {
    await withLead(async ({ fixture, batchId, writer, photo, write, read }) => {
      const observe = async (x: number, marking: string) => {
        const base = (await read()).revision
        const result = await write((client) =>
          recordObservation(client, writer, {
            base_revision: base,
            evidence_version_id: photo.version,
            region: region(x, 50),
            readings: readings(marking),
          }),
        )
        assert.ok(result.ok)
        return result.id
      }
      const first = await observe(0, 'A')
      const formedAt = (await read()).revision
      const lot = await write((client) =>
        proposeLot(client, writer, {
          base_revision: formedAt,
          label: 'A lot',
          observation_ids: [first],
        }),
      )
      assert.ok(lot.ok)
      const second = await observe(100, 'A again')
      const { operatorReviewService } = await import('#/operator-review/operator-review.service.ts')
      const { grantManual } = await import('#/review/grants.ts')
      await grantManual(fixture.db.pool, fixture.api.name, 'api')
      await fixture.db.pool.query('UPDATE capture_lot SET operator_edited=true WHERE id=$1', [
        lot.id,
      ])
      const suggestedAt = (await read()).revision
      const suggestion = await write((client) =>
        proposeLot(client, writer, {
          base_revision: suggestedAt,
          lot_id: lot.id,
          observation_ids: [second],
        }),
      )
      assert.ok(suggestion.ok && suggestion.suggested)
      await operatorReviewService(fixture.api.pool, fixture.config).restructure(
        batchId,
        randomUUID(),
        {
          expected_revision: (await read()).revision,
          preview: false,
          change: {
            kind: 'split_lot',
            lot_id: lot.id,
            children: [
              { label: 'A1', quantity: '1' },
              { label: 'A2', quantity: '1' },
            ],
          },
        } as never,
      )
      const after = await read()
      assert.deepEqual(
        after.evidence_observations.find((o) => o.id === second)!.suggested_lot_ids,
        [],
      )
    })
  })

  test('correcting a reading marks only the lot that used it for re-examination, until the lead looks again', async () => {
    await withLead(async ({ writer, photo, write, read, edit }) => {
      const start = await read()
      const first = await write((client) =>
        recordObservation(client, writer, {
          base_revision: start.revision,
          evidence_version_id: photo.version,
          region: region(0),
          readings: readings('BC547'),
        }),
      )
      assert.ok(first.ok)
      const second = await write((client) =>
        recordObservation(client, writer, {
          base_revision: first.revision,
          evidence_version_id: photo.version,
          region: region(300),
          readings: readings('BC557'),
        }),
      )
      assert.ok(second.ok)
      const lotA = await write((client) =>
        proposeLot(client, writer, {
          base_revision: second.revision,
          label: 'BC547 transistors',
          observation_ids: [first.id],
        }),
      )
      assert.ok(lotA.ok)
      const lotB = await write((client) =>
        proposeLot(client, writer, {
          base_revision: lotA.revision,
          label: 'BC557 transistors',
          observation_ids: [second.id],
        }),
      )
      assert.ok(lotB.ok)

      const corrected = await edit({
        kind: 'observation',
        observation_id: first.id,
        evidence_version_id: photo.version,
        region: region(0),
        // The operator's reading carries no level.
        readings: { markings: ['BC548'] },
      })
      assert.strictEqual(corrected.status, 200, JSON.stringify(corrected.value))
      const after = await read()
      const lotOf = (id: string) => after.lots.find((lot) => lot.id === id)!
      assert.strictEqual(lotOf(lotA.id!).reexamine, true)
      assert.strictEqual(lotOf(lotB.id!).reexamine, false)

      const looked = await write((client) =>
        proposeLot(client, writer, {
          base_revision: after.revision,
          lot_id: lotA.id,
          observation_ids: [first.id],
        }),
      )
      assert.ok(looked.ok)
      assert.strictEqual((await read()).lots.find((lot) => lot.id === lotA.id)!.reexamine, false)
    })
  })

  test('the operator excludes a lot with a reason and includes it again; the lead session cannot', async () => {
    await withLead(async ({ writer, photo, write, read, edit }) => {
      const start = await read()
      const seen = await write((client) =>
        recordObservation(client, writer, {
          base_revision: start.revision,
          evidence_version_id: photo.version,
          region: region(0),
          readings: readings('BC547'),
        }),
      )
      assert.ok(seen.ok)
      const lot = await write((client) =>
        proposeLot(client, writer, {
          base_revision: seen.revision,
          label: 'BC547 transistors',
          observation_ids: [seen.id],
        }),
      )
      assert.ok(lot.ok)

      const excluded = await edit({ kind: 'lot_exclusion', lot_id: lot.id!, reason: 'Bent leads' })
      assert.strictEqual(excluded.status, 200, JSON.stringify(excluded.value))
      const after = await read()
      const mark = after.lots.find((item) => item.id === lot.id)!.excluded
      assert.strictEqual(mark?.reason, 'Bent leads')
      assert.ok(Number.isFinite(Date.parse(mark?.at ?? '')))

      // The lead session has no grant on the exclusion, so it can neither clear nor set it.
      await expect(
        write((client) =>
          client.query(
            'UPDATE capture_lot SET excluded_reason=NULL, excluded_at=NULL WHERE id=$1',
            [lot.id],
          ),
        ),
      ).rejects.toSatisfy(
        (value) => ((error: { code?: string }) => error.code === '42501')(value) === true,
      )

      const included = await edit({ kind: 'lot_exclusion', lot_id: lot.id!, reason: null })
      assert.strictEqual(included.status, 200, JSON.stringify(included.value))
      assert.strictEqual(
        (await read()).lots.find((item) => item.id === lot.id)!.excluded,
        undefined,
      )

      const notALot = await edit({ kind: 'lot_exclusion', lot_id: photo.version, reason: 'Nope' })
      assert.strictEqual(notALot.status, 404)
    })
  })

  test('a lot keeps when it was formed, set by the database and never changed', async () => {
    await withLead(async ({ writer, photo, write, read }) => {
      const start = await read()
      const seen = await write((client) =>
        recordObservation(client, writer, {
          base_revision: start.revision,
          evidence_version_id: photo.version,
          region: region(0),
          readings: readings('BC547'),
        }),
      )
      assert.ok(seen.ok)
      const before = Date.now()
      const lot = await write((client) =>
        proposeLot(client, writer, {
          base_revision: seen.revision,
          label: 'BC547 transistors',
          observation_ids: [seen.id],
        }),
      )
      assert.ok(lot.ok)
      const formed = (await read()).lots.find((item) => item.id === lot.id)!.formed_at
      assert.ok(formed)
      assert.ok(Date.parse(formed) >= before - 1000 && Date.parse(formed) <= Date.now() + 1000)

      await expect(
        write((client) =>
          client.query("UPDATE capture_lot SET formed_at='2000-01-01T00:00:00Z' WHERE id=$1", [
            lot.id,
          ]),
        ),
      ).rejects.toSatisfy(
        (value) =>
          ((error: { code?: string }) => error.code === '42501' || error.code === '23000')(
            value,
          ) === true,
      )
      const stored = await write(
        async (client) =>
          (await client.query(`SELECT formed_at FROM capture_lot WHERE id=$1`, [lot.id])).rows[0]
            .formed_at as Date,
      )
      assert.strictEqual(stored.toISOString(), formed)
    })
  })

  test("a lot's quantity taken from its counts follows a same-item mark, and the lead looks again", async () => {
    await withLead(async ({ writer, photo, write, read, edit }) => {
      const observe = async (x: number, count: number) => {
        const current = await read()
        const seen = await write((client) =>
          recordObservation(client, writer, {
            base_revision: current.revision,
            evidence_version_id: photo.version,
            region: region(x),
            readings: readings('1N4148'),
            visible_count: count,
          }),
        )
        assert.ok(seen.ok)
        return seen
      }
      const first = await observe(0, 200)
      const second = await observe(200, 200)
      const bag = await write((client) =>
        proposeLot(client, writer, {
          base_revision: second.revision,
          label: '1N4148 diodes',
          observation_ids: [first.id, second.id],
        }),
      )
      assert.ok(bag.ok)
      const estimate = { value: '400', basis: 'Two bags of 200.' }
      await write((client) => recordLotEstimate(client, writer, bag.id!, estimate))
      const lot = async () => (await read()).lots.find((item) => item.id === bag.id)!
      const quantity = async () => (await lot()).quantity

      // Before the estimate is accepted, an estimate taken from the counts follows them too.
      await edit({ kind: 'observation_same_item', observation_id: second.id, same_as: first.id })
      assert.strictEqual((await lot()).estimated_quantity, '200')
      await edit({ kind: 'observation_same_item', observation_id: second.id, same_as: null })
      assert.strictEqual((await lot()).estimated_quantity, '400')

      await edit({ kind: 'lot', id: bag.id!, quantity: { mode: 'set', value: '400' } })

      await edit({ kind: 'observation_same_item', observation_id: second.id, same_as: first.id })
      assert.deepEqual(await quantity(), { mode: 'set', value: '200' })
      assert.strictEqual((await lot()).reexamine, true)
      await edit({ kind: 'observation_same_item', observation_id: second.id, same_as: null })
      assert.deepEqual(await quantity(), { mode: 'set', value: '400' })

      // A quantity the operator chose apart from the counts is theirs, and stays.
      await edit({ kind: 'lot', id: bag.id!, quantity: { mode: 'set', value: '350' } })
      await edit({ kind: 'observation_same_item', observation_id: second.id, same_as: first.id })
      assert.deepEqual(await quantity(), { mode: 'set', value: '350' })
    })
  })

  test('an operator lot inheriting the batch quantity takes its own count when a mark changes it', async () => {
    await withLead(async ({ writer, photo, write, read, edit }) => {
      const ids: string[] = []
      for (const x of [0, 200]) {
        const current = await read()
        const seen = await write((client) =>
          recordObservation(client, writer, {
            base_revision: current.revision,
            evidence_version_id: photo.version,
            region: region(x),
            readings: readings('1N4148'),
            visible_count: 200,
          }),
        )
        assert.ok(seen.ok)
        ids.push(seen.id!)
      }
      await edit({ kind: 'add_lot', label: 'Diode bag', note: 'Diode bag', part_subject_id: null })
      const bag = (await read()).lots.find((item) => item.label === 'Diode bag')!
      for (const observation of ids) {
        await edit({ kind: 'observation_move', observation_id: observation, lot_id: bag.id })
      }
      await edit({ kind: 'defaults', quantity: { mode: 'set', value: '400' } })
      const quantity = async () => (await read()).lots.find((item) => item.id === bag.id)!.quantity
      assert.deepEqual(await quantity(), { mode: 'inherit' })

      await edit({ kind: 'observation_same_item', observation_id: ids[1], same_as: ids[0] })
      assert.deepEqual(await quantity(), { mode: 'set', value: '200' })
      await edit({ kind: 'observation_same_item', observation_id: ids[1], same_as: null })
      assert.deepEqual(await quantity(), { mode: 'set', value: '400' })
    })
  })

  test('the operator marks one bag seen twice as the same item, so the lot counts it once', async () => {
    await withLead(async ({ writer, photo, write, read, edit }) => {
      const observe = async (x: number, count: number) => {
        const current = await read()
        const seen = await write((client) =>
          recordObservation(client, writer, {
            base_revision: current.revision,
            evidence_version_id: photo.version,
            region: region(x),
            readings: readings('1N4148'),
            visible_count: count,
          }),
        )
        assert.ok(seen.ok)
        return seen
      }
      const first = await observe(0, 200)
      const second = await observe(200, 200)
      const lone = await observe(400, 50)
      const bag = await write((client) =>
        proposeLot(client, writer, {
          base_revision: lone.revision,
          label: '1N4148 diodes',
          observation_ids: [first.id, second.id],
        }),
      )
      assert.ok(bag.ok)
      const other = await write(async (client) =>
        proposeLot(client, writer, {
          base_revision: bag.revision,
          label: 'Loose diodes',
          observation_ids: [lone.id],
        }),
      )
      assert.ok(other.ok)
      const count = async () => lotItemCount((await read()).evidence_observations ?? [], bag.id!)
      assert.strictEqual(await count(), 400)

      const marked = await edit({
        kind: 'observation_same_item',
        observation_id: second.id,
        same_as: first.id,
      })
      assert.strictEqual(marked.status, 200, JSON.stringify(marked.value))
      const after = await read()
      assert.strictEqual(
        after.evidence_observations.find((item) => item.id === second.id)?.same_item_as,
        first.id,
      )
      assert.deepEqual(
        after.lots.find((item) => item.id === bag.id)?.evidence_observation_ids?.sort(),
        [first.id, second.id].sort(),
      )
      assert.strictEqual(await count(), 200)

      // The lead session has no grant on the mark.
      await expect(
        write((client) =>
          client.query('UPDATE capture_evidence_observation SET same_item_as=NULL WHERE id=$1', [
            second.id,
          ]),
        ),
      ).rejects.toSatisfy(
        (value) => ((error: { code?: string }) => error.code === '42501')(value) === true,
      )

      const across = await edit({
        kind: 'observation_same_item',
        observation_id: lone.id,
        same_as: first.id,
      })
      assert.strictEqual(across.status, 409)
      assert.strictEqual((across.value as { code?: string }).code, 'same_item_different_lots')
      const itself = await edit({
        kind: 'observation_same_item',
        observation_id: first.id,
        same_as: first.id,
      })
      assert.strictEqual(itself.status, 400)

      const cleared = await edit({
        kind: 'observation_same_item',
        observation_id: second.id,
        same_as: null,
      })
      assert.strictEqual(cleared.status, 200, JSON.stringify(cleared.value))
      assert.strictEqual(
        (await read()).evidence_observations.find((item) => item.id === second.id)?.same_item_as,
        undefined,
      )
      assert.strictEqual(await count(), 400)

      // Moving one of a marked pair to another lot ends the mark.
      await edit({ kind: 'observation_same_item', observation_id: second.id, same_as: first.id })
      const moved = await edit({
        kind: 'observation_move',
        observation_id: second.id,
        lot_id: other.id!,
      })
      assert.strictEqual(moved.status, 200, JSON.stringify(moved.value))
      const final = await read()
      assert.strictEqual(
        final.evidence_observations.find((item) => item.id === second.id)?.same_item_as,
        undefined,
      )
      assert.strictEqual(
        (
          await write(
            async (client) =>
              (
                await client.query(
                  'SELECT same_item_as FROM capture_evidence_observation WHERE id=$1',
                  [second.id],
                )
              ).rows[0],
          )
        ).same_item_as,
        null,
      )
    })
  })

  test('the batch list counts steps, evidence and possible duplicates until they are marked as one', async () => {
    await withLead(async ({ fixture, batchId, writer, photo, write, read, edit }) => {
      await grantManual(fixture.db.pool, fixture.api.name, 'api')
      const config = {
        ...devConfig({
          INTAKE_ORIGIN: 'http://127.0.0.1:4333',
          INTAKE_CREDENTIAL_REF: 'inbox-fixture',
          INTAKE_DEV_API_KEY: 'fake-only',
        }),
        ...fixture.config,
        mediaEnabled: true,
      }
      const workflow = async () =>
        (
          await inboxProjection(fixture.api.pool, config, {}, fixture.config, fieldQuestionMemory())
        ).batches.find((batch) => batch.id === batchId)!.workflow
      const observe = async (x: number, marking: string) => {
        const current = await read()
        const seen = await write((client) =>
          recordObservation(client, writer, {
            base_revision: current.revision,
            evidence_version_id: photo.version,
            region: region(x),
            readings: readings(marking),
            visible_count: 200,
          }),
        )
        assert.ok(seen.ok)
        return seen
      }
      const first = await observe(0, '1N4148')
      const second = await observe(200, '1N4148')
      const lot = await write((client) =>
        proposeLot(client, writer, {
          base_revision: second.revision,
          label: '1N4148 diodes',
          observation_ids: [first.id, second.id],
        }),
      )
      assert.ok(lot.ok)

      const listed = await workflow()
      assert.strictEqual(listed.possible_duplicates, 1)
      assert.deepEqual(listed.evidence, { photos: 1, documents: 0, other: 0 })
      assert.ok(listed.steps)
      assert.ok(listed.steps.examine.jobs >= 1)
      assert.deepEqual(listed.steps.research, { jobs: 0, ready: 0, running: 0 })

      const marked = await edit({
        kind: 'observation_same_item',
        observation_id: second.id,
        same_as: first.id,
      })
      assert.strictEqual(marked.status, 200, JSON.stringify(marked.value))
      assert.strictEqual((await workflow()).possible_duplicates, 0)
    })
  })

  test('a reading keeps what kind of source it came from and its level', async () => {
    await withLead(async ({ writer, photo, write, read }) => {
      const start = await read()
      const seen = await write((client) =>
        recordObservation(client, writer, {
          base_revision: start.revision,
          evidence_version_id: photo.version,
          region: region(0),
          readings: { markings: ['BC547'], source_kind: 'label', confidence: 'medium' },
        }),
      )
      assert.ok(seen.ok)
      const after = await read()
      const kept = after.evidence_observations.find((item) => item.id === seen.id)
      assert.deepEqual(kept?.readings, {
        markings: ['BC547'],
        source_kind: 'label',
        confidence: 'medium',
      })
    })
  })
})
