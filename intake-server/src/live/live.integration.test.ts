import { manualClock, useSystemClock, withClock } from '#test/support/clocks.ts'
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import WebSocket from 'ws'
import type { PoolClient } from 'pg'
import { until } from '@invimport/test-kit/io'
import {
  LIVE_PROTOCOL,
  LIVE_REPLAY_WINDOW,
  LIVE_TOPICS,
  validate,
  type LiveFrameDto,
} from '@invimport/contracts'
import { manualFixture } from '#test/support/manual.ts'
import { singleProvider } from '#test/support/agent-settings.ts'
import { saveAgentSettings } from '#/agents/settings.service.ts'
import { appendEvent } from '#/db/authority.ts'
import { liveProjection } from '#/live/projection.service.ts'
import { isEventKind } from '#/live/topics.ts'

useSystemClock()

describe('live', () => {
  async function connect(fixture: Awaited<ReturnType<typeof manualFixture>>) {
    const frames: LiveFrameDto[] = []
    const socket = new WebSocket(fixture.config.origin.replace('http:', 'ws:') + '/api/v1/live', {
      headers: { origin: fixture.config.origin },
      handshakeTimeout: 5000,
    })
    socket.on('message', (bytes) => {
      const frame: unknown = JSON.parse(bytes.toString())
      validate('LiveFrame', frame)
      frames.push(frame as LiveFrameDto)
    })
    await once(socket, 'open', { signal: AbortSignal.timeout(5000) })
    const bootstrap = await fixture.http('/bootstrap')
    return {
      socket,
      frames,
      subscribe: (cursors: unknown[] = []) =>
        socket.send(
          JSON.stringify({
            type: 'subscribe',
            protocol: LIVE_PROTOCOL,
            csrf_token: bootstrap.value.csrf_token,
            cursors,
          }),
        ),
    }
  }

  test('commit-ordered projection hints retain exact cursors, reset gaps and refuse other scopes', async () => {
    const fixture = await manualFixture()
    const client = await fixture.db.pool.connect()
    try {
      const capture = await fixture.seedCapture()
      const stream = capture.batch.cursor.stream_id
      const before = capture.batch.cursor.sequence
      await client.query('BEGIN')
      const next = await appendEvent(client, stream, 'capture_changed', { safe: true })
      assert.strictEqual(BigInt(next), BigInt(before) + 1n)
      const hidden = await liveProjection(fixture.api.pool, fixture.config, [capture.batch.cursor])
      assert.strictEqual(hidden.heads[0].sequence, before)
      await client.query('COMMIT')
      const committed = await liveProjection(fixture.api.pool, fixture.config, [
        capture.batch.cursor,
      ])
      assert.strictEqual(committed.heads[0].sequence, next)
      assert.strictEqual(committed.heads[0].reset, false)
      await fixture.db.pool.query('UPDATE ui_stream SET head=$2 WHERE id=$1', [
        stream,
        '9007199254740992',
      ])
      await client.query('BEGIN')
      await appendEvent(client, stream, 'capture_changed', {})
      await client.query('COMMIT')
      const exact = await liveProjection(fixture.api.pool, fixture.config, [
        { stream_id: stream, sequence: '9007199254740992' },
      ])
      assert.strictEqual(exact.heads[0].sequence, '9007199254740993')
      assert.strictEqual(exact.heads[0].reset, false)
      const expired = await liveProjection(fixture.api.pool, fixture.config, [capture.batch.cursor])
      assert.strictEqual(expired.heads[0].reset, true)
      const future = await liveProjection(fixture.api.pool, fixture.config, [
        { stream_id: stream, sequence: '9007199254740994' },
      ])
      assert.strictEqual(future.heads[0].reset, true)
      const otherActor = { ...fixture.config, actorId: randomUUID() }
      assert.deepEqual((await liveProjection(fixture.api.pool, otherActor, [])).heads, [])
      await expect(
        liveProjection(fixture.api.pool, { ...fixture.config, targetContextId: randomUUID() }, []),
      ).rejects.toThrow(/live_context_changed/)
    } finally {
      await client.query('ROLLBACK').catch(() => undefined)
      client.release()
      await fixture.dispose()
    }
  })

  test('actual WebSocket publishes committed edits, reconnects from retained cursors, and never dispatches effects', async () => {
    const fixture = await manualFixture()
    let socket: WebSocket | undefined
    try {
      const capture = await fixture.seedCapture()
      const first = await connect(fixture)
      socket = first.socket
      first.subscribe()
      await until(
        'first peer ready frame',
        async () => first.frames,
        (frames) => frames.some((frame) => frame.type === 'ready'),
      )
      const ready = first.frames.find((frame) => frame.type === 'ready')!
      assert.strictEqual(ready.type, 'ready')
      const edited = await fixture.http(`/batches/${capture.batch.id}/edits`, {
        expected_revision: capture.batch.revision,
        change: { kind: 'batch', title: 'Changed with a live channel' },
      })
      assert.strictEqual(edited.status, 200)
      await until(
        'first peer changed frame',
        async () => first.frames,
        (frames) => frames.some((frame) => frame.type === 'changed'),
      )
      const changed = first.frames.find((frame) => frame.type === 'changed')!
      assert.strictEqual(changed.type, 'changed')
      assert.strictEqual(changed.sequence, edited.value.cursor.sequence)
      assert.strictEqual(changed.reset, false)
      assert.deepEqual(changed.topics, ['capture'])
      assert.strictEqual(changed.progress_count, 0)
      assert.strictEqual(changed.status_covered, false)
      assert.strictEqual('payload' in changed, false)
      socket.close()
      await once(socket, 'close')
      const second = await connect(fixture)
      socket = second.socket
      // A subscription names cursors without the batch binding `ready` adds.
      second.subscribe(ready.cursors.map(({ stream_id, sequence }) => ({ stream_id, sequence })))
      await until(
        'second peer ready frame',
        async () => second.frames,
        (frames) => frames.some((frame) => frame.type === 'ready'),
      )
      const current = second.frames.find((frame) => frame.type === 'ready')!
      assert.strictEqual(current.type, 'ready')
      assert.strictEqual(current.cursors[0].sequence, changed.sequence)
      assert.strictEqual(
        (await fixture.fake.records()).filter((row) => row.method === 'POST').length,
        0,
      )
    } finally {
      socket?.terminate()
      await fixture.dispose()
    }
  })

  test('WebSocket rejects cross-origin upgrades, bad authorization, stale protocol and command frames', async () => {
    const fixture = await manualFixture()
    const sockets: WebSocket[] = []
    try {
      const rejected = new WebSocket(
        fixture.config.origin.replace('http:', 'ws:') + '/api/v1/live',
        {
          headers: { origin: 'http://127.0.0.1:9999' },
        },
      )
      sockets.push(rejected)
      rejected.on('error', () => undefined)
      const [, response] = await once(rejected, 'unexpected-response', {
        signal: AbortSignal.timeout(5000),
      })
      assert.strictEqual(response.statusCode, 403)
      response.destroy()
      rejected.terminate()
      const validCsrf = (await fixture.http('/bootstrap')).value.csrf_token as string
      const repeatedStream = randomUUID()
      for (const [message, code, expectedReason] of [
        [
          {
            type: 'subscribe',
            protocol: LIVE_PROTOCOL,
            csrf_token: '0'.repeat(64),
            cursors: [],
          },
          1008,
          'subscription_refused',
        ],
        [{ type: 'subscribe', protocol: 'bench-intake-live/0' }, 1002, 'version_mismatch'],
        // Tabs from earlier protocols (/1, /2) are told to update before contract validation runs.
        [
          {
            type: 'subscribe',
            protocol: 'bench-intake-live/1',
            csrf_token: '0'.repeat(64),
            batch_id: null,
            cursors: [],
          },
          1002,
          'version_mismatch',
        ],
        [
          {
            type: 'subscribe',
            protocol: 'bench-intake-live/2',
            csrf_token: '0'.repeat(64),
            batch_id: null,
            cursors: [],
          },
          1002,
          'version_mismatch',
        ],
        [
          {
            type: 'subscribe',
            protocol: LIVE_PROTOCOL,
            csrf_token: validCsrf,
            batch_id: null,
            cursors: [],
          },
          1008,
          'invalid_subscription',
        ],
        // The schema's uniqueItems rejects identical cursor objects.
        [
          {
            type: 'subscribe',
            protocol: LIVE_PROTOCOL,
            csrf_token: validCsrf,
            cursors: [
              { stream_id: repeatedStream, sequence: '1' },
              { stream_id: repeatedStream, sequence: '1' },
            ],
          },
          1008,
          'invalid_subscription',
        ],
        // Distinct objects for one stream pass the schema; the stream-ID check refuses them.
        [
          {
            type: 'subscribe',
            protocol: LIVE_PROTOCOL,
            csrf_token: validCsrf,
            cursors: [
              { stream_id: repeatedStream, sequence: '1' },
              { stream_id: repeatedStream, sequence: '2' },
            ],
          },
          1008,
          'subscription_refused',
        ],
        [{ type: 'cancel', run_id: randomUUID() }, 1008, 'invalid_subscription'],
      ] as const) {
        const { socket } = await connect(fixture)
        sockets.push(socket)
        const closed = once(socket, 'close', { signal: AbortSignal.timeout(5000) })
        socket.send(JSON.stringify(message))
        const [actualCode, actualReason] = (await closed) as [number, Buffer]
        assert.strictEqual(actualCode, code)
        assert.strictEqual(actualReason.toString(), expectedReason)
      }
      assert.strictEqual(
        (await fixture.fake.records()).filter((row) => row.method === 'POST').length,
        0,
      )
    } finally {
      for (const socket of sockets) socket.terminate()
      await fixture.dispose()
    }
  })

  test('WebSocket connection and input bounds reject excess peers without any target effects', async () => {
    const fixture = await manualFixture()
    const sockets: WebSocket[] = []
    try {
      for (let index = 0; index < 8; index++) {
        const connection = await connect(fixture)
        sockets.push(connection.socket)
        connection.subscribe()
      }
      const excess = new WebSocket(fixture.config.origin.replace('http:', 'ws:') + '/api/v1/live', {
        headers: { origin: fixture.config.origin },
      })
      sockets.push(excess)
      excess.on('error', () => undefined)
      const [, response] = await once(excess, 'unexpected-response', {
        signal: AbortSignal.timeout(5000),
      })
      assert.strictEqual(response.statusCode, 403)
      response.destroy()
      excess.terminate()
      const oversized = sockets[0]
      const closed = once(oversized, 'close', { signal: AbortSignal.timeout(5000) })
      oversized.send('x'.repeat(16385))
      assert.notStrictEqual((await closed)[0], 1000)
      assert.strictEqual(
        (await fixture.fake.records()).filter((row) => row.method === 'POST').length,
        0,
      )
    } finally {
      for (const socket of sockets) socket.terminate()
      await fixture.dispose()
    }
  })

  test('a subscribed socket sends its heartbeat while the next projection is waiting on PostgreSQL', async () => {
    const manual = manualClock(Date.now())
    await withClock(manual.clock, async () => {
      const fixture = await manualFixture()
      const lock = await fixture.db.pool.connect()
      let socket: WebSocket | undefined
      try {
        const peer = await connect(fixture)
        socket = peer.socket
        peer.subscribe()
        await until(
          'peer ready frame',
          async () => peer.frames,
          (frames) => frames.some((frame) => frame.type === 'ready'),
        )
        // Advance to 8 s in 1 s steps, waiting for each projection tick's query to go idle before
        // advancing again so no projection trips its 5 s deadline, then lock capture_batch and
        // confirm the next projection is blocked on PostgreSQL before advancing to the 10 s heartbeat.
        const activeApiQueries = async () => {
          const rows = await fixture.db.pool.query<{ wait_event_type: string | null }>(
            `SELECT wait_event_type FROM pg_stat_activity
             WHERE datname = current_database() AND usename = $1 AND state = 'active'`,
            [fixture.api.name],
          )
          return rows.rows
        }
        for (let i = 0; i < 8; i += 1) {
          manual.advance(1_000)
          await until(
            'projection tick settles',
            async () => {
              await new Promise((resolve) => setTimeout(resolve, 10))
              return (await activeApiQueries()).length
            },
            (active) => active === 0,
          )
        }
        await lock.query('BEGIN')
        await lock.query('LOCK TABLE public.capture_batch IN ACCESS EXCLUSIVE MODE')
        manual.advance(1_000)
        await until('next projection is blocked on PostgreSQL', activeApiQueries, (rows) =>
          rows.some((row) => row.wait_event_type === 'Lock'),
        )
        manual.advance(1_000)
        const heartbeat = await until(
          'heartbeat frame',
          async () => peer.frames,
          (frames) => frames.some((frame) => frame.type === 'heartbeat'),
        )
        assert.ok(heartbeat.some((frame) => frame.type === 'heartbeat'))
      } finally {
        await lock.query('ROLLBACK').catch(() => undefined)
        lock.release()
        socket?.terminate()
        await fixture.dispose()
      }
    })
  })

  test('every kind an installed trigger writes to the event journal has topics', async () => {
    const fixture = await manualFixture()
    try {
      const functions = await fixture.db.pool.query<{ name: string; body: string }>(
        `SELECT p.proname AS name, p.prosrc AS body
         FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='public' AND p.prosrc ILIKE '%INSERT INTO public.ui_event%'`,
      )
      const written = new Map<string, string>()
      for (const { name, body } of functions.rows) {
        const inserts = body.matchAll(
          /INSERT INTO public\.ui_event\s*\([^)]*\)\s*VALUES\s*\([^,]+,[^,]+,\s*'([a-z_]+)'/gi,
        )
        for (const insert of inserts) {
          written.set(name, insert[1])
        }
      }
      // Each journal-writing trigger function names its kind as a literal the pattern reads.
      assert.ok(written.size > 0)
      assert.deepEqual([...written.keys()].sort(), functions.rows.map((row) => row.name).sort())
      for (const [name, kind] of written) {
        assert.ok(isEventKind(kind), `${name} writes unmapped kind ${kind}`)
      }
    } finally {
      await fixture.dispose()
    }
  })

  test('a retained event of a kind this server does not map still hints its stream', async () => {
    const fixture = await manualFixture()
    try {
      const capture = await fixture.seedCapture()
      const stream = capture.batch.cursor.stream_id
      const before = BigInt(capture.batch.cursor.sequence)
      // A test-only row, as a newer or older server could have left; no writer here can append it.
      await fixture.db.pool.query(
        `WITH head AS (UPDATE ui_stream SET head=head+1 WHERE id=$1 RETURNING head)
       INSERT INTO ui_event(stream_id,sequence,kind,public_bytes)
       SELECT $1, head, 'retired_kind', convert_to('{}','UTF8') FROM head`,
        [stream],
      )
      assert.strictEqual(isEventKind('retired_kind'), false)
      const projected = await liveProjection(fixture.api.pool, fixture.config, [
        capture.batch.cursor,
      ])
      assert.strictEqual(BigInt(projected.heads[0].sequence), before + 1n)
      // A kind this server can't map is a reset, so the browser rereads everything.
      assert.strictEqual(projected.heads[0].reset, true)
      assert.deepEqual(projected.heads[0].topics, [...LIVE_TOPICS])
    } finally {
      await fixture.dispose()
    }
  })

  test('a short window with a missing row is a reset naming every topic', async () => {
    const fixture = await manualFixture()
    try {
      const capture = await fixture.seedCapture()
      const stream = capture.batch.cursor.stream_id
      // Test-only: the head moves two but only the second row exists.
      await fixture.db.pool.query(
        `WITH head AS (UPDATE ui_stream SET head=head+2 WHERE id=$1 RETURNING head)
       INSERT INTO ui_event(stream_id,sequence,kind,public_bytes)
       SELECT $1, head, 'capture_changed', convert_to('{}','UTF8') FROM head`,
        [stream],
      )
      const projected = await liveProjection(fixture.api.pool, fixture.config, [
        capture.batch.cursor,
      ])
      assert.strictEqual(
        BigInt(projected.heads[0].sequence),
        BigInt(capture.batch.cursor.sequence) + 2n,
      )
      assert.strictEqual(projected.heads[0].reset, true)
      assert.deepEqual(projected.heads[0].topics, [...LIVE_TOPICS])
    } finally {
      await fixture.dispose()
    }
  })

  /**
   * Moves a batch to a fresh context of the same target, so it leaves the live scope. A batch's
   * identity is immutable, so this test-only move runs with triggers off in its transaction.
   */
  async function leaveScope(client: PoolClient, targetId: string, batchId: string) {
    const context = randomUUID()
    await client.query('SET LOCAL session_replication_role = replica')
    await client.query(
      `INSERT INTO target_context(id,target_id,generation,context_digest)
     SELECT $1,$2,max(generation)+1,decode(repeat('ab',32),'hex') FROM target_context
     WHERE target_id=$2`,
      [context, targetId],
    )
    await client.query('UPDATE capture_batch SET target_context_id=$2 WHERE id=$1', [
      batchId,
      context,
    ])
  }

  async function streamOf(fixture: Awaited<ReturnType<typeof manualFixture>>, batchId: string) {
    const row = await fixture.db.pool.query<{ stream_id: string }>(
      'SELECT stream_id FROM capture_batch WHERE id=$1',
      [batchId],
    )
    return row.rows[0].stream_id
  }

  test('a window names the topics of its committed kinds; a reset names every topic', async () => {
    const fixture = await manualFixture()
    const client = await fixture.db.pool.connect()
    try {
      const capture = await fixture.seedCapture()
      const stream = capture.batch.cursor.stream_id
      const from = [capture.batch.cursor]
      await client.query('BEGIN')
      await appendEvent(client, stream, 'capture_changed', {})
      await appendEvent(client, stream, 'session_status', {
        batch_id: capture.batch.id,
        session_id: randomUUID(),
        seq: '1',
      })
      await appendEvent(client, stream, 'capture_observation', {})
      await client.query('COMMIT')
      const mixed = await liveProjection(fixture.api.pool, fixture.config, from)
      assert.strictEqual(mixed.heads[0].reset, false)
      assert.deepEqual(mixed.heads[0].topics, ['capture', 'status'])

      await client.query('BEGIN')
      for (let index = 0; index <= LIVE_REPLAY_WINDOW; index++) {
        await appendEvent(client, stream, 'session_changed', {})
      }
      await client.query('COMMIT')
      const overflow = await liveProjection(fixture.api.pool, fixture.config, from)
      assert.strictEqual(overflow.heads[0].reset, true)
      assert.deepEqual(overflow.heads[0].topics, [...LIVE_TOPICS])

      const unknown = await liveProjection(fixture.api.pool, fixture.config, [
        { stream_id: stream, sequence: '0' },
      ])
      assert.strictEqual(unknown.heads[0].reset, true)
      assert.deepEqual(unknown.heads[0].topics, [...LIVE_TOPICS])
    } finally {
      await client.query('ROLLBACK').catch(() => undefined)
      client.release()
      await fixture.dispose()
    }
  })

  test('an edit committed before the initial ready is in its cursor; one after it is a changed frame', async () => {
    const fixture = await manualFixture()
    let socket: WebSocket | undefined
    try {
      const capture = await fixture.seedCapture()
      const before = await fixture.http(`/batches/${capture.batch.id}/edits`, {
        expected_revision: capture.batch.revision,
        change: { kind: 'batch', title: 'Edited before subscribing' },
      })
      assert.strictEqual(before.status, 200)
      const live = await connect(fixture)
      socket = live.socket
      live.subscribe([capture.batch.cursor])
      await until(
        'ready frame',
        async () => live.frames,
        (frames) => frames.some((frame) => frame.type === 'ready'),
      )
      const ready = live.frames.find((frame) => frame.type === 'ready')!
      assert.strictEqual(ready.type, 'ready')
      assert.deepEqual(ready.cursors, [{ ...before.value.cursor, batch_id: capture.batch.id }])
      const after = await fixture.http(`/batches/${capture.batch.id}/edits`, {
        expected_revision: before.value.revision,
        change: { kind: 'batch', title: 'Edited after subscribing' },
      })
      assert.strictEqual(after.status, 200)
      await until(
        'changed frame',
        async () => live.frames,
        (frames) => frames.some((frame) => frame.type === 'changed'),
      )
      const changed = live.frames.filter((frame) => frame.type === 'changed')
      assert.deepEqual(changed, [
        {
          type: 'changed',
          protocol: LIVE_PROTOCOL,
          batch_id: capture.batch.id,
          stream_id: capture.batch.cursor.stream_id,
          sequence: after.value.cursor.sequence,
          reset: false,
          topics: ['capture'],
          progress_count: 0,
          status_covered: false,
        },
      ])
    } finally {
      socket?.terminate()
      await fixture.dispose()
    }
  })

  test('a committed settings save sends each socket one agent_settings frame; an earlier, uncommitted or unchanged one sends none', async () => {
    const fixture = await manualFixture()
    const sockets: WebSocket[] = []
    let writer: PoolClient | undefined
    try {
      const capture = await fixture.seedCapture()
      // Saved before either socket's first pass: `ready` covers it. The fixture's API role has
      // no grant to save settings, so the owner's pool writes them.
      const saved = await saveAgentSettings(
        fixture.db.pool,
        fixture.config,
        singleProvider({
          expected_revision: '0',
          selection: { provider: 'codex', authentication: 'subscription', model: 'gpt-test-one' },
        }),
      )
      assert.strictEqual(saved.revision, '1')
      const peers = [await connect(fixture), await connect(fixture)]
      for (const peer of peers) {
        sockets.push(peer.socket)
        peer.subscribe()
      }
      const count = (peer: (typeof peers)[number], type: LiveFrameDto['type']) =>
        peer.frames.filter((frame) => frame.type === type).length
      const settingsFrames = (peer: (typeof peers)[number]) =>
        peer.frames.filter((frame) => frame.type === 'agent_settings')
      for (const peer of peers) {
        await until(
          'ready frame',
          async () => count(peer, 'ready'),
          (ready) => ready === 1,
        )
      }
      let revision = capture.batch.revision
      // A committed edit shows as a `changed` frame, which proves a pass ran after it.
      const passRan = async (title: string) => {
        const expected = count(peers[0], 'changed') + 1
        const edited = await fixture.http(`/batches/${capture.batch.id}/edits`, {
          expected_revision: revision,
          change: { kind: 'batch', title },
        })
        assert.strictEqual(edited.status, 200)
        revision = edited.value.revision
        for (const peer of peers) {
          await until(
            `changed frame ${expected}`,
            async () => count(peer, 'changed'),
            (changed) => changed === expected,
          )
        }
      }

      writer = await fixture.db.pool.connect()
      await writer.query('BEGIN')
      const bumped = await writer.query(
        `UPDATE agent_settings SET revision = revision + 1
         WHERE actor_id = $1 AND target_id = $2 AND target_context_id = $3`,
        [fixture.config.actorId, fixture.config.targetId, fixture.config.targetContextId],
      )
      assert.strictEqual(bumped.rowCount, 1)
      await passRan('Edited while a settings save is uncommitted')
      assert.deepEqual(peers.map(settingsFrames), [[], []])

      await writer.query('COMMIT')
      for (const peer of peers) {
        await until(
          'agent_settings frame',
          async () => settingsFrames(peer).length,
          (frames) => frames === 1,
        )
      }
      await passRan('Edited after the settings save')
      for (const peer of peers) {
        assert.deepEqual(settingsFrames(peer), [
          { type: 'agent_settings', protocol: LIVE_PROTOCOL, revision: '2' },
        ])
        assert.strictEqual(count(peer, 'ready'), 1)
      }
    } finally {
      await writer?.query('ROLLBACK').catch(() => {})
      writer?.release()
      for (const socket of sockets) {
        socket.terminate()
      }
      await fixture.dispose()
    }
  })

  test('a stream leaving a subscription that stays authorized gets one replacement ready', async () => {
    const fixture = await manualFixture()
    let socket: WebSocket | undefined
    try {
      const first = await fixture.seedCapture()
      const extra = async (title: string) => {
        const created = await fixture.http('/batches', { title, note: 'Leaves scope.' })
        assert.strictEqual(created.status, 201)
        const id = (created.value as { id: string }).id
        return { id, stream: await streamOf(fixture, id) }
      }
      const other = await extra('Second batch')
      const third = await extra('Third batch')
      const stream = first.batch.cursor.stream_id
      const live = await connect(fixture)
      socket = live.socket
      live.subscribe()
      await until(
        'ready frame',
        async () => live.frames,
        (frames) => frames.some((frame) => frame.type === 'ready'),
      )
      const ready = live.frames.find((frame) => frame.type === 'ready')!
      assert.strictEqual(ready.type, 'ready')
      const batchOf = new Map([
        [stream, first.batch.id],
        [other.stream, other.id],
        [third.stream, third.id],
      ])
      assert.deepEqual(
        new Set(ready.cursors.map((cursor) => cursor.stream_id)),
        new Set(batchOf.keys()),
      )
      for (const cursor of ready.cursors) {
        assert.strictEqual(cursor.batch_id, batchOf.get(cursor.stream_id))
      }
      const seen = live.frames.length
      const readies = () => live.frames.slice(seen).filter((frame) => frame.type === 'ready')
      const commit = async (work: (client: PoolClient) => Promise<string | void>) => {
        const client = await fixture.db.pool.connect()
        try {
          await client.query('BEGIN')
          const result = await work(client)
          await client.query('COMMIT')
          return result
        } finally {
          client.release()
        }
      }

      // In one commit the first stream advances and the second leaves scope.
      const head = (await commit(async (client) => {
        const next = await appendEvent(client, stream, 'capture_changed', {})
        await leaveScope(client, fixture.config.targetId, other.id)
        return next
      })) as string
      await until(
        'replacement ready frame',
        async () => readies(),
        (frames) => frames.length === 1,
      )
      const replacement = readies()[0]
      assert.strictEqual(replacement.type, 'ready')
      assert.deepEqual(
        new Set(replacement.cursors.map((cursor) => `${cursor.stream_id}@${cursor.sequence}`)),
        new Set([
          `${stream}@${head}`,
          `${third.stream}@${ready.cursors.find((c) => c.stream_id === third.stream)!.sequence}`,
        ]),
      )

      // A removal alone, with every surviving head unchanged, still sends one.
      await commit((client) => leaveScope(client, fixture.config.targetId, third.id))
      await until(
        'second ready frame',
        async () => readies(),
        (frames) => frames.length === 2,
      )
      const alone = readies()[1]
      assert.strictEqual(alone.type, 'ready')
      assert.deepEqual(alone.cursors, [
        { stream_id: stream, sequence: head, batch_id: first.batch.id },
      ])

      // A later pass hints the next edit and repeats neither replacement.
      const next = (await commit((client) =>
        appendEvent(client, stream, 'capture_changed', {}),
      )) as string
      await until(
        'changed frame after the replacement',
        async () => live.frames.slice(seen),
        (frames) => frames.some((frame) => frame.type === 'changed'),
      )
      const after = live.frames.slice(seen)
      assert.strictEqual(readies().length, 2)
      assert.deepEqual(
        after.filter((frame) => frame.type === 'changed').map((frame) => frame.sequence),
        [next],
      )
    } finally {
      socket?.terminate()
      await fixture.dispose()
    }
  })

  test('ready names the history; a head below the last sent cursor is a replacement ready', async () => {
    const fixture = await manualFixture()
    let socket: WebSocket | undefined
    try {
      const capture = await fixture.seedCapture()
      const stream = capture.batch.cursor.stream_id
      const history = (await fixture.http('/bootstrap')).value.history_id
      assert.strictEqual(typeof history, 'string')
      const live = await connect(fixture)
      socket = live.socket
      live.subscribe([capture.batch.cursor])
      await until(
        'ready frame',
        async () => live.frames,
        (frames) => frames.some((frame) => frame.type === 'ready'),
      )
      const ready = live.frames.find((frame) => frame.type === 'ready')!
      assert.strictEqual(ready.type, 'ready')
      assert.strictEqual(ready.history_id, history)
      const head = BigInt(ready.cursors[0].sequence)
      const seen = live.frames.length

      // Test-only: the stream's newest event is gone and its head moves back, as after a restore
      // that kept the same history identity.
      const client = await fixture.db.pool.connect()
      try {
        await client.query('BEGIN')
        await client.query('SET LOCAL session_replication_role = replica')
        await client.query('DELETE FROM ui_event WHERE stream_id=$1 AND sequence=$2', [
          stream,
          head.toString(),
        ])
        await client.query('UPDATE ui_stream SET head=$2 WHERE id=$1', [
          stream,
          (head - 1n).toString(),
        ])
        await client.query('COMMIT')
      } finally {
        client.release()
      }
      await until(
        'replacement ready frame',
        async () => live.frames.slice(seen),
        (frames) => frames.some((frame) => frame.type === 'ready'),
      )
      const after = live.frames.slice(seen)
      const replacement = after.find((frame) => frame.type === 'ready')!
      assert.strictEqual(replacement.type, 'ready')
      assert.deepEqual(replacement.cursors, [
        { stream_id: stream, sequence: (head - 1n).toString(), batch_id: capture.batch.id },
      ])
      assert.strictEqual(replacement.history_id, history)
      assert.deepEqual(
        after.filter((frame) => frame.type === 'changed'),
        [],
      )
    } finally {
      socket?.terminate()
      await fixture.dispose()
    }
  })
})
