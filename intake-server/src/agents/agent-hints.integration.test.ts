import { useSystemClock } from '#test/support/clocks.ts'
import { test, describe } from 'vitest'
import { testCleanup } from '@invimport/test-kit'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { PoolClient } from 'pg'
import type { ProcessingSnapshotDto } from '@invimport/contracts'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { processingFixture } from '#test/support/processing.ts'
import { lotSession } from '#test/support/sessions.ts'
import { formedBatch } from '#test/support/lot-pipeline.ts'
import { recordsReader } from '#/records/reader.service.ts'
import { processingService } from '#/processing/processing.service.ts'
import { captureInTransaction, lockCaptureForEdit } from '#/capture/capture.service.ts'
import { transaction } from '#/db/database.ts'
import { recoverHeldCapacity, type HeldCapacityChecks } from '#/agents/held-capacity.service.ts'
import {
  interruptRunningSessions,
  interruptSession,
  queueSessionResume,
} from '#/agents/session/session-runner.service.ts'
import { recordSentEffort } from '#/agents/session/sessions.service.ts'
import { lockAgentSupervisor } from '#/agents/worker.service.ts'
import { setAllPause, setBatchPause } from '#/agents/pause.service.ts'
import { issueSessionCapability } from '#/agents/tools/capability.service.ts'
import { submitSessionInbox } from '#/agents/tools/inbox.service.ts'
import { startSessionToolServer } from '#/agents/tools/server.ts'
import { discardLog } from '#/events/log.ts'

useSystemClock()

describe('agent-hints', () => {
  type Fixture = Awaited<ReturnType<typeof processingFixture>>

  /** A batch stream's head and the kinds of the events it gained since `from`. */
  async function streamOf(fixture: Fixture, batchId: string, from = 0n) {
    const rows = await fixture.db.pool.query<{ stream_id: string; head: string }>(
      `SELECT b.stream_id, s.head::text AS head
       FROM capture_batch b JOIN ui_stream s ON s.id=b.stream_id
      WHERE b.id=$1`,
      [batchId],
    )
    const { stream_id: streamId, head } = rows.rows[0]
    const events = await fixture.db.pool.query<{ kind: string }>(
      'SELECT kind FROM ui_event WHERE stream_id=$1 AND sequence>$2 ORDER BY sequence',
      [streamId, from.toString()],
    )
    return { streamId, head: BigInt(head), kinds: events.rows.map((row) => row.kind) }
  }

  /** Runs `run` and returns the kinds the batch's stream gained meanwhile. */
  async function eventsDuring(fixture: Fixture, batchId: string, run: () => Promise<unknown>) {
    const before = await streamOf(fixture, batchId)
    await run()
    const after = await streamOf(fixture, batchId, before.head)
    assert.equal(after.head - before.head, BigInt(after.kinds.length))
    return after.kinds
  }

  async function heldSlot(fixture: Fixture, attemptId: string) {
    await fixture.db.pool.query(
      `INSERT INTO agent_slot(actor_id,slot_index,attempt_id,claimed_at,turn,turn_child)
     VALUES($1,0,$2,now(),1,'none')`,
      [fixture.identity.actor, attemptId],
    )
  }

  async function recoverAsSupervisor(
    fixture: Fixture,
    confirmVmReaped?: HeldCapacityChecks['confirmVmReaped'],
  ) {
    const { owner } = await lockAgentSupervisor(fixture.runner.pool, fixture.config)
    try {
      return await recoverHeldCapacity(owner, fixture.config, {
        log: discardLog(),
        confirmVmReaped,
      })
    } finally {
      owner.release(true)
    }
  }

  test('releasing a running session’s slot interrupts it and publishes one Processing hint', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const capture = await fixture.seedCapture()
    const session = await lotSession(fixture, capture, capture.packetA)
    await heldSlot(fixture, session.attempt)
    const kinds = await eventsDuring(fixture, capture.batch.id, () => recoverAsSupervisor(fixture))
    // The interruption moved the attempt, so the hint is Processing's, not the session list's.
    assert.deepEqual(kinds, ['processing_changed'])
  })

  test('releasing a terminal session’s slot publishes a slot-release hint', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const capture = await fixture.seedCapture()
    const session = await lotSession(fixture, capture, capture.packetA)
    await heldSlot(fixture, session.attempt)
    await fixture.db.pool.query(
      "UPDATE agent_session SET session_state='finished' WHERE attempt_id=$1",
      [session.attempt],
    )
    const kinds = await eventsDuring(fixture, capture.batch.id, () => recoverAsSupervisor(fixture))
    assert.deepEqual(kinds, ['session_slot_released'])
    const slot = await fixture.db.pool.query('SELECT 1 FROM agent_slot WHERE attempt_id=$1', [
      session.attempt,
    ])
    assert.equal(slot.rowCount, 0)
  })

  test('releasing the slot of a session whose attempt was cancelled publishes a session hint', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const capture = await fixture.seedCapture()
    const session = await lotSession(fixture, capture, capture.packetA)
    await heldSlot(fixture, session.attempt)
    // Cancelled after the session's turn started: recovery settles only the session.
    await fixture.db.pool.query("UPDATE processing_attempt SET state='cancelled' WHERE id=$1", [
      session.attempt,
    ])
    const kinds = await eventsDuring(fixture, capture.batch.id, () => recoverAsSupervisor(fixture))
    assert.deepEqual(kinds, ['session_changed'])
    const state = await fixture.db.pool.query<{ session_state: string }>(
      'SELECT session_state FROM agent_session WHERE attempt_id=$1',
      [session.attempt],
    )
    assert.equal(state.rows[0].session_state, 'cancelled')
  })

  test('a slot release takes its stream head only after its slot update', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const capture = await fixture.seedCapture()
    const session = await lotSession(fixture, capture, capture.packetA)
    await heldSlot(fixture, session.attempt)
    const { streamId } = await streamOf(fixture, capture.batch.id)
    const competitor: PoolClient = await fixture.db.pool.connect()
    let recovering: Promise<unknown> | undefined
    try {
      await competitor.query('BEGIN')
      await competitor.query("SET LOCAL lock_timeout='5s'")
      await competitor.query('UPDATE ui_stream SET head=head WHERE id=$1', [streamId])
      recovering = recoverAsSupervisor(fixture)
      recovering.catch(() => undefined)
      await untilLockWait(fixture)
      // Waiting on the head, the release already holds its slot row: publication came last.
      await assert.rejects(
        fixture.db.pool.query(`SELECT 1 FROM agent_slot WHERE attempt_id=$1 FOR UPDATE NOWAIT`, [
          session.attempt,
        ]),
        (error: { code?: string }) => error.code === '55P03',
      )
      await competitor.query('COMMIT')
    } finally {
      await competitor.query('ROLLBACK').catch(() => undefined)
      competitor.release(true)
    }
    assert.ok(recovering)
    await recovering
    const slot = await fixture.db.pool.query('SELECT 1 FROM agent_slot WHERE attempt_id=$1', [
      session.attempt,
    ])
    assert.equal(slot.rowCount, 0)
  })

  test('a slot release that loses its compare-and-update publishes nothing', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const capture = await fixture.seedCapture()
    const session = await lotSession(fixture, capture, capture.packetA)
    await fixture.db.pool.query(
      `INSERT INTO agent_slot(actor_id,slot_index,attempt_id,claimed_at,turn,turn_child,vm_command)
     VALUES($1,0,$2,now(),1,'vm','{"command":"a"}')`,
      [fixture.identity.actor, session.attempt],
    )
    const kinds = await eventsDuring(fixture, capture.batch.id, () =>
      recoverAsSupervisor(fixture, async () => {
        await fixture.db.pool.query('UPDATE agent_slot SET turn=2 WHERE attempt_id=$1', [
          session.attempt,
        ])
        return true
      }),
    )
    assert.deepEqual(kinds, [])
  })

  test('the start sweep’s interruption publishes a Processing hint', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const capture = await fixture.seedCapture()
    await lotSession(fixture, capture, capture.packetA)
    const kinds = await eventsDuring(fixture, capture.batch.id, () =>
      interruptRunningSessions(fixture.runner.pool, fixture.config),
    )
    assert.deepEqual(kinds, ['processing_changed'])
  })

  test('an interruption whose transaction rolls back publishes nothing and changes nothing', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const capture = await fixture.seedCapture()
    const session = await lotSession(fixture, capture, capture.packetA)
    const kinds = await eventsDuring(fixture, capture.batch.id, () =>
      assert.rejects(
        transaction(fixture.runner.pool, async (client) => {
          const published = await interruptSession(
            client,
            {
              attemptId: session.attempt,
              jobId: session.job,
              batchId: capture.batch.id,
              turnCount: 0n,
            },
            discardLog(),
          )
          assert.equal(published, true)
          throw new Error('rolled_back')
        }),
        /rolled_back/,
      ),
    )
    assert.deepEqual(kinds, [])
    const state = await fixture.db.pool.query<{ state: string }>(
      'SELECT state FROM processing_attempt WHERE id=$1',
      [session.attempt],
    )
    assert.equal(state.rows[0].state, 'running')
  })

  test('recording the effort a turn sent publishes a session hint', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const capture = await fixture.seedCapture()
    const session = await lotSession(fixture, capture, capture.packetA)
    const kinds = await eventsDuring(fixture, capture.batch.id, () =>
      recordSentEffort(fixture.runner.pool, fixture.config, session.attempt, 'high'),
    )
    assert.deepEqual(kinds, ['session_changed'])
  })

  test('recording sent effort never depends on the Capture snapshot building', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const capture = await fixture.seedCapture()
    const session = await lotSession(fixture, capture, capture.packetA)
    // More than a snapshot's bytes may hold, so Capture can't be built at all.
    await fixture.db.pool.query(
      `WITH ids AS (SELECT gen_random_uuid() AS id FROM generate_series(1,1500)),
       s AS (INSERT INTO capture_subject(batch_id,id,kind,label) SELECT $1,id,'part',repeat('x',250) FROM ids RETURNING id)
     INSERT INTO capture_part(batch_id,id) SELECT $1,id FROM s`,
      [capture.batch.id],
    )
    await assert.rejects(
      transaction(fixture.runner.pool, (client) =>
        captureInTransaction(client, fixture.config, capture.batch.id),
      ),
      /capture_capacity/,
    )
    const kinds = await eventsDuring(fixture, capture.batch.id, () =>
      recordSentEffort(fixture.runner.pool, fixture.config, session.attempt, 'high'),
    )
    assert.deepEqual(kinds, ['session_changed'])
    const sent = await fixture.db.pool.query<{ sent_effort: string }>(
      'SELECT sent_effort FROM agent_session WHERE attempt_id=$1',
      [session.attempt],
    )
    assert.equal(sent.rows[0].sent_effort, 'high')
  })

  test('recording sent effort refuses an attempt whose batch is outside the binding’s scope', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const capture = await fixture.seedCapture()
    const session = await lotSession(fixture, capture, capture.packetA)
    // An inconsistent retained row: the attempt's command is in scope, its batch belongs elsewhere.
    const admin = await fixture.db.pool.connect()
    try {
      await admin.query('BEGIN')
      await admin.query('SET LOCAL session_replication_role = replica')
      const stranger = randomUUID()
      await admin.query(
        "INSERT INTO operator(id,identity_kind,subject_key) VALUES($1,'development',$2)",
        [stranger, `stranger-${stranger}`],
      )
      await admin.query('UPDATE capture_batch SET actor_id=$2 WHERE id=$1', [
        capture.batch.id,
        stranger,
      ])
      await admin.query('COMMIT')
    } finally {
      admin.release()
    }
    const head = async () =>
      (
        await fixture.db.pool.query<{ head: string }>(
          'SELECT s.head::text AS head FROM ui_stream s JOIN capture_batch b ON b.stream_id=s.id WHERE b.id=$1',
          [capture.batch.id],
        )
      ).rows[0].head
    const before = await head()
    await assert.rejects(
      recordSentEffort(fixture.runner.pool, fixture.config, session.attempt, 'high'),
      /attempt_not_found/,
    )
    assert.equal(await head(), before)
    const sent = await fixture.db.pool.query<{ sent_effort: string | null }>(
      'SELECT sent_effort FROM agent_session WHERE attempt_id=$1',
      [session.attempt],
    )
    assert.equal(sent.rows[0].sent_effort, null)
  })

  test('the Records read, which a sessions hint leaves alone, reads no session table', async (t) => {
    // Agent sessions have proposed lots and asked questions, and media is on.
    const { fixture, store, batchId } = await formedBatch(t, { images: true })
    const readRecords = recordsReader(
      fixture.api.pool,
      fixture.config as never,
      fixture.config,
      Boolean(store),
    )
    const before = await readRecords(batchId)
    // The session-free Processing read gives Records the same jobs and proposals as the full read.
    const processing = processingService(fixture.api.pool, fixture.config, lockCaptureForEdit)
    const recordsInput = (snapshot: ProcessingSnapshotDto) =>
      snapshot.jobs.map(({ id, stage, state, proposals }) => ({ id, stage, state, proposals }))
    const full = recordsInput(await processing.read(batchId))
    assert.ok(full.some((job) => job.proposals.length > 0))
    assert.deepEqual(recordsInput(await processing.read(batchId, { sessions: false })), full)
    const tables = await fixture.db.pool.query<{ name: string }>(
      "SELECT quote_ident(tablename) AS name FROM pg_tables WHERE schemaname='public' AND tablename LIKE 'agent_session%'",
    )
    assert.ok(tables.rows.length >= 5)
    const holder = await fixture.db.pool.connect()
    try {
      await holder.query('BEGIN')
      await holder.query(
        `LOCK TABLE ${tables.rows.map((row) => row.name).join(', ')} IN ACCESS EXCLUSIVE MODE`,
      )
      // Any read of a session table would wait for the lock and miss this limit.
      const read = readRecords(batchId)
      const limit = new Promise<'blocked'>((resolve) => setTimeout(() => resolve('blocked'), 3000))
      const during = await Promise.race([read, limit])
      await holder.query('ROLLBACK')
      await read
      assert.notEqual(during, 'blocked')
      assert.deepEqual(during, before)
    } finally {
      holder.release()
    }
  })

  test('pause and resume publish one Processing hint per batch', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const capture = await fixture.seedCapture()
    const paused = await eventsDuring(fixture, capture.batch.id, () =>
      setBatchPause(fixture.api.pool, fixture.config, capture.batch.id, true),
    )
    assert.deepEqual(paused, ['processing_changed'])
    const resumed = await eventsDuring(fixture, capture.batch.id, () =>
      setAllPause(fixture.api.pool, fixture.config, false),
    )
    assert.deepEqual(resumed, ['processing_changed'])
  })

  /** Two live batches whose stream IDs sort opposite to their batch IDs. */
  async function oppositelyOrderedBatches(fixture: Fixture) {
    for (let tries = 0; tries < 32; tries++) {
      const first = await fixture.seedCapture()
      const second = await fixture.seedCapture()
      const a = await streamOf(fixture, first.batch.id)
      const b = await streamOf(fixture, second.batch.id)
      const batchOrder = first.batch.id < second.batch.id
      const streamOrder = a.streamId < b.streamId
      if (batchOrder !== streamOrder) {
        const streams = [a.streamId, b.streamId].sort()
        return { lower: streams[0], higher: streams[1], captures: [first, second] }
      }
      await fixture.db.pool.query('UPDATE capture_batch SET archived=true WHERE id = ANY($1)', [
        [first.batch.id, second.batch.id],
      ])
    }
    throw new Error('no oppositely ordered batches')
  }

  /** Waits until a backend is waiting on a lock, so the competing order is established. */
  async function untilLockWait(fixture: Fixture) {
    for (let tries = 0; tries < 200; tries++) {
      const waiting = await fixture.db.pool.query(
        `SELECT 1 FROM pg_stat_activity
        WHERE datname=current_database() AND wait_event_type='Lock'`,
      )
      if (waiting.rowCount) {
        return
      }
      await delay(25)
    }
    throw new Error('no lock wait')
  }

  test('Pause all takes its stream heads in stream order, whatever the batch order', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const { lower, higher } = await oppositelyOrderedBatches(fixture)
    const competitor: PoolClient = await fixture.db.pool.connect()
    let pausing: ReturnType<typeof setAllPause> | undefined
    try {
      await competitor.query('BEGIN')
      await competitor.query("SET LOCAL lock_timeout='3s'")
      await competitor.query('UPDATE ui_stream SET head=head WHERE id=$1', [lower])
      pausing = setAllPause(fixture.api.pool, fixture.config, true)
      pausing.catch(() => undefined)
      await untilLockWait(fixture)
      // In stream order the pause waits on the lower head holding no other, so this lock is free.
      await competitor.query('UPDATE ui_stream SET head=head WHERE id=$1', [higher])
      await competitor.query('COMMIT')
    } finally {
      await competitor.query('ROLLBACK').catch(() => undefined)
      competitor.release(true)
    }
    assert.ok(pausing)
    const result = await pausing
    assert.equal(result.batch_ids.length, 2)
  })

  test('instruction relay takes its stream heads in stream order, whatever the batch order', async (t) => {
    const { deliverMissingInstructions } = await import('#/agents/instructions.service.ts')
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const { lower, higher, captures } = await oppositelyOrderedBatches(fixture)
    for (const capture of captures) {
      await lotSession(fixture, capture, capture.packetA)
      await fixture.db.pool.query(
        `INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id)
       VALUES(gen_random_uuid(),$1,NULL,(SELECT revision FROM capture_batch WHERE id=$1),$2,$3)`,
        [capture.batch.id, 'Keep the packets apart.', fixture.identity.actor],
      )
    }
    const competitor: PoolClient = await fixture.db.pool.connect()
    let relaying: Promise<number> | undefined
    try {
      await competitor.query('BEGIN')
      await competitor.query("SET LOCAL lock_timeout='3s'")
      await competitor.query('UPDATE ui_stream SET head=head WHERE id=$1', [lower])
      relaying = deliverMissingInstructions(fixture.runner.pool, fixture.config)
      relaying.catch(() => undefined)
      await untilLockWait(fixture)
      // In stream order the relay waits on the lower head holding no other, so this lock is free.
      await competitor.query('UPDATE ui_stream SET head=head WHERE id=$1', [higher])
      await competitor.query('COMMIT')
    } finally {
      await competitor.query('ROLLBACK').catch(() => undefined)
      competitor.release(true)
    }
    assert.ok(relaying)
    assert.equal(await relaying, 2)
  })

  test('an inbox item publishes an inbox hint', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const capture = await fixture.seedCapture()
    const session = await lotSession(fixture, capture, capture.packetA)
    const kinds = await eventsDuring(fixture, capture.batch.id, () =>
      submitSessionInbox(fixture.api.pool, {
        binding: fixture.config,
        batchId: capture.batch.id,
        lineageId: session.job,
        actorId: fixture.identity.actor,
        idempotencyKey: `chat:${randomUUID()}`,
        kind: 'chat',
        payload: { text: 'Count the packet again.' },
      }),
    )
    assert.deepEqual(kinds, ['session_inbox_changed'])
  })

  test('a wake that finds its attempt cancelled settles the session and publishes a session hint', async (t) => {
    const fixture = await processingFixture()
    testCleanup(t).after(() => fixture.dispose())
    const capture = await fixture.seedCapture()
    const session = await lotSession(fixture, capture, capture.packetA)
    await fixture.db.pool.query(
      "UPDATE agent_session SET session_state='waiting_input' WHERE attempt_id=$1",
      [session.attempt],
    )
    await submitSessionInbox(fixture.api.pool, {
      binding: fixture.config,
      batchId: capture.batch.id,
      lineageId: session.job,
      actorId: fixture.identity.actor,
      idempotencyKey: `chat:${randomUUID()}`,
      kind: 'chat',
      payload: { text: 'Count the packet again.' },
    })
    // Cancelled after the sweep would have chosen the session, before its wake.
    await fixture.db.pool.query("UPDATE processing_attempt SET state='cancelled' WHERE id=$1", [
      session.attempt,
    ])
    const kinds = await eventsDuring(fixture, capture.batch.id, () =>
      transaction(fixture.runner.pool, (client) => queueSessionResume(client, session.job)),
    )
    assert.deepEqual(kinds, ['session_changed'])
    const state = await fixture.db.pool.query<{ session_state: string }>(
      'SELECT session_state FROM agent_session WHERE attempt_id=$1',
      [session.attempt],
    )
    assert.equal(state.rows[0].session_state, 'cancelled')
  })

  async function connect(url: string, token: string) {
    const client = new Client({ name: 'agent-hints-test', version: '1' })
    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    )
    return client
  }

  test('status lines publish status hints, replies and inbox reads session hints; an applied mode publishes Processing’s', async () => {
    const fixture = await processingFixture()
    const server = await startSessionToolServer({
      log: discardLog(),
      pool: fixture.runner.pool,
      config: fixture.config,
      statusIntervalMs: 0,
    })
    try {
      await toolHints(fixture, server.url)
    } finally {
      await server.close()
      await fixture.dispose()
    }
  })

  async function toolHints(fixture: Fixture, url: string) {
    const capture = await fixture.seedCapture()
    const session = await lotSession(fixture, capture, capture.packetA)
    const token = await transaction(fixture.runner.pool, (client) =>
      issueSessionCapability(client, session.attempt),
    )
    const tools = await connect(url, token)
    try {
      const call = (name: string, args: Record<string, unknown>) =>
        tools.callTool({ name, arguments: args })

      const status = await eventsDuring(fixture, capture.batch.id, () =>
        call('status', { text: 'Reading the label' }),
      )
      assert.deepEqual(status, ['session_status'])

      const message = randomUUID()
      await fixture.db.pool.query(
        `INSERT INTO agent_session_inbox(id,session_lineage_id,seq,kind,payload,idempotency_key,actor_id)
       VALUES($1,$2,1,'chat','{"text":"Count again."}',$3,$4)`,
        [message, session.job, `chat:${message}`, fixture.identity.actor],
      )
      const read = await eventsDuring(fixture, capture.batch.id, () =>
        call('read_inbox', { after_seq: '1' }),
      )
      assert.deepEqual(read, ['session_changed'])
      const reply = await eventsDuring(fixture, capture.batch.id, () =>
        call('reply', { inbox_item_id: message, text: 'Counted 21.' }),
      )
      assert.deepEqual(reply, ['session_changed'])

      // Acknowledging a `match` item records the attempt's mode, which is Processing state.
      const revision = randomUUID()
      await fixture.db.pool.query(
        `INSERT INTO agent_session_inbox(id,session_lineage_id,seq,kind,payload,idempotency_key)
       VALUES($1,$2,2,'revision',$3,$4)`,
        [
          revision,
          session.job,
          JSON.stringify({
            changes: [
              {
                kind: 'match',
                lot_id: capture.packetA.id,
                to: '1',
                generation: '1',
                identity_revision: '1',
                mode: { stage: 'research', mode: 'full' },
              },
            ],
          }),
          `revision:${revision}`,
        ],
      )
      const applied = await eventsDuring(fixture, capture.batch.id, () =>
        call('read_inbox', { after_seq: '2' }),
      )
      assert.deepEqual(applied, ['processing_changed'])
      const modes = await fixture.db.pool.query(
        'SELECT 1 FROM processing_attempt_mode WHERE attempt_id=$1',
        [session.attempt],
      )
      assert.equal(modes.rowCount, 1)
    } finally {
      await tools.close()
    }
  }
})
