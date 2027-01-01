import { useSystemClock } from '#test/support/clocks.ts'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { assert, expect, test, describe } from 'vitest'
import type { PoolClient } from 'pg'
import { validate, type CaptureSnapshotDto } from '@invimport/contracts'
import {
  captureService,
  lockCaptureForInputs,
  lockCaptureForInputSettlement,
} from '#/capture/capture.service.ts'
import { CaptureError } from '#/capture/model.ts'
import { blobLockCoordinates } from './blobs/blob-digest.ts'
import { lockBlob } from './blobs/blob-locks.service.ts'
import { editMedia } from '#/media/edit.service.ts'
import { MediaInputUnavailableError } from '#/media/input-errors.ts'
import {
  readMediaInputScopeResults,
  readMediaInputs,
  readMediaInputScopes,
} from '#/media/inputs.service.ts'
import { lockMediaInputScopes } from '#/media/locked-inputs.service.ts'
import { mediaRemovalImpact, operatorMediaSnapshot } from '#/media/read.service.ts'
import {
  insertScopeCommand,
  mediaScopeFixture,
  type ScopeEvidence,
} from '#test/support/media-input-scopes.ts'

useSystemClock()

describe('media-input-scopes', () => {
  // Independent published byte budget, not imported from the implementation guard.
  const PUBLISHED_INPUT_MAX_BYTES = 256 * 1024

  function captureFailure(code: string) {
    return (error: unknown) => error instanceof CaptureError && error.code === code
  }

  function unavailable(reason: 'not_ready' | 'capacity') {
    return (error: unknown) =>
      error instanceof MediaInputUnavailableError && error.reason === reason
  }

  async function readOnly(client: PoolClient) {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  }

  async function rollback(client: PoolClient) {
    await client.query('ROLLBACK').catch(() => undefined)
  }

  function expectedPins(evidence: readonly ScopeEvidence[]) {
    return evidence
      .map((item) => ({ version_id: item.versionId, digest: item.digest }))
      .sort((left, right) => left.version_id.localeCompare(right.version_id))
  }

  test('media scope reads stay read-only and snapshot-consistent while a writer changes relevant links', async () => {
    const fixture = await mediaScopeFixture()
    const reader = await fixture.pool.connect()
    try {
      const [evidence] = await fixture.seedEvidence([fixture.firstLotId])
      await readOnly(reader)
      const before = await readMediaInputs(reader, fixture.binding, fixture.batch.id, [
        fixture.firstLotId,
      ])
      assert.deepEqual(
        before.versions.map((version) => version.versionId),
        [evidence.versionId],
      )
      const locks = await reader.query(
        `SELECT locktype FROM pg_catalog.pg_locks
       WHERE pid=pg_catalog.pg_backend_pid() AND locktype IN ('advisory','tuple')`,
      )
      assert.deepEqual(
        locks.rows,
        [],
        'A read must not retain capture-row or media advisory exclusion',
      )

      await editMedia(fixture.pool, fixture.binding, fixture.batch.id, randomUUID(), {
        expected_revision: '1',
        change: {
          kind: 'link',
          evidence_id: evidence.evidenceId,
          subject_id: fixture.firstLotId,
          linked: false,
        },
      })
      const repeated = await readMediaInputs(reader, fixture.binding, fixture.batch.id, [
        fixture.firstLotId,
      ])
      assert.deepEqual(repeated.bytes, before.bytes)
      await reader.query('COMMIT')

      await readOnly(reader)
      const current = await readMediaInputs(reader, fixture.binding, fixture.batch.id, [
        fixture.firstLotId,
      ])
      assert.deepEqual(current.versions, [])
      assert.notDeepEqual(current.digest, before.digest)
      await reader.query('COMMIT')

      for (const wrongBinding of [
        { ...fixture.binding, actorId: randomUUID() },
        { ...fixture.binding, targetId: randomUUID() },
        { ...fixture.binding, targetContextId: randomUUID() },
      ]) {
        await readOnly(reader)
        await expect(
          readMediaInputs(reader, wrongBinding, fixture.batch.id, [fixture.firstLotId]),
        ).rejects.toSatisfy((value) => captureFailure('not_found')(value) === true)
        await rollback(reader)
      }
      const foreignCapture = captureService(fixture.pool, fixture.binding)
      const otherCreated = await foreignCapture.create(randomUUID(), {
        title: 'Other owned batch',
        note: '',
      })
      validate('CaptureSnapshot', otherCreated)
      const otherBatch = otherCreated as CaptureSnapshotDto
      const otherEdited = await foreignCapture.edit(otherBatch.id, randomUUID(), {
        expected_revision: otherBatch.revision,
        change: { kind: 'add_lot', label: 'Foreign subject', note: '', part_subject_id: null },
      })
      validate('CaptureSnapshot', otherEdited)
      const otherLotId = (otherEdited as CaptureSnapshotDto).lots[0].id
      await readOnly(reader)
      await expect(
        readMediaInputs(reader, fixture.binding, fixture.batch.id, [otherLotId]),
      ).rejects.toSatisfy((value) => captureFailure('not_found')(value) === true)
      await expect(readMediaInputs(reader, fixture.binding, randomUUID(), [])).rejects.toSatisfy(
        (value) => captureFailure('not_found')(value) === true,
      )
      await expect(
        readMediaInputs(reader, fixture.binding, fixture.batch.id, [randomUUID()]),
      ).rejects.toSatisfy((value) => captureFailure('not_found')(value) === true)
    } finally {
      await rollback(reader)
      reader.release()
      await fixture.dispose()
    }
  })

  test('per-closure blockers preserve ready scopes and command capacity refuses the whole reservation', async () => {
    const fixture = await mediaScopeFixture()
    const client = await fixture.pool.connect()
    try {
      const ready = await fixture.seedEvidence([fixture.firstLotId])
      await fixture.seedEvidence([fixture.secondLotId], 1, false)
      await fixture.seedEvidence([fixture.emptyLotId], 65)
      await readOnly(client)
      const results = await readMediaInputScopeResults(client, fixture.binding, fixture.batch.id, [
        [fixture.firstLotId],
        [fixture.secondLotId],
        [fixture.emptyLotId],
        [],
      ])
      assert.strictEqual(results[0].kind, 'ready')
      if (results[0].kind !== 'ready' || results[3].kind !== 'ready') {
        throw new Error('Expected independently ready closures')
      }
      assert.deepEqual(
        results[0].inputs.versions.map((version) => version.versionId),
        [ready[0].versionId],
      )
      assert.deepEqual(results[1], { kind: 'blocked', code: 'media_not_ready' })
      assert.deepEqual(results[2], { kind: 'blocked', code: 'media_input_capacity' })
      assert.deepEqual(results[3].inputs.versions, [])
      const tooManyScopes = Array.from({ length: 101 }, () => [fixture.firstLotId])
      await expect(
        readMediaInputScopeResults(client, fixture.binding, fixture.batch.id, tooManyScopes),
      ).rejects.toSatisfy((value) => unavailable('capacity')(value) === true)
      await expect(
        readMediaInputScopes(client, fixture.binding, fixture.batch.id, [
          [fixture.firstLotId],
          [fixture.secondLotId],
        ]),
      ).rejects.toSatisfy((value) => unavailable('not_ready')(value) === true)
      await client.query('COMMIT')

      await client.query('BEGIN')
      await lockCaptureForInputs(client, fixture.binding, fixture.batch.id)
      await expect(
        lockMediaInputScopes(client, fixture.binding, fixture.batch.id, [
          [fixture.firstLotId],
          [fixture.emptyLotId],
        ]),
      ).rejects.toSatisfy((value) => unavailable('capacity')(value) === true)
      await rollback(client)
      const retained = await fixture.pool.query(
        'SELECT count(*)::text AS count FROM media_command_binding',
      )
      assert.strictEqual(retained.rows[0].count, '0')
    } finally {
      await rollback(client)
      client.release()
      await fixture.dispose()
    }
  })

  test('media is read and reserved for a batch whose Capture contents can’t be read', async () => {
    const fixture = await mediaScopeFixture()
    const client = await fixture.pool.connect()
    try {
      const [evidence] = await fixture.seedEvidence([fixture.firstLotId])
      await client.query('BEGIN')
      // A guard keeps the column as it was created.
      await client.query('SET LOCAL session_replication_role = replica')
      await client.query('UPDATE capture_batch SET creation_notices=$2::jsonb WHERE id=$1', [
        fixture.batch.id,
        '[{"field":"unknown"}]',
      ])
      await client.query('COMMIT')

      await client.query('BEGIN')
      const scopes = [[fixture.firstLotId]]
      const [read] = await readMediaInputScopes(client, fixture.binding, fixture.batch.id, scopes)
      const [held] = await lockMediaInputScopes(client, fixture.binding, fixture.batch.id, scopes)
      assert.deepEqual(
        read.versions.map((version) => version.versionId),
        [evidence.versionId],
      )
      assert.strictEqual(held.manifestDigest, read.digest.toString('hex'))
      await expect(
        lockMediaInputScopes(client, fixture.binding, fixture.batch.id, [[randomUUID()]]),
      ).rejects.toSatisfy((value) => captureFailure('not_found')(value) === true)
      await client.query('ROLLBACK')

      await expect(
        captureService(fixture.pool, fixture.binding).read(fixture.batch.id),
      ).rejects.toThrow('invalid_contract')
      // The operator's page and removal preview name lots, so they need the contents.
      const evidenceIds = [evidence.evidenceId]
      for (const operatorRead of [
        () => operatorMediaSnapshot(client, fixture.binding, fixture.batch.id),
        () => mediaRemovalImpact(client, fixture.binding, fixture.batch.id, evidenceIds),
      ]) {
        await client.query('BEGIN')
        await expect(operatorRead()).rejects.toThrow('invalid_contract')
        await client.query('ROLLBACK')
      }
    } finally {
      await rollback(client)
      client.release()
      await fixture.dispose()
    }
  })

  test('media input byte capacity rejects a broad closure while the same 64 versions fit a narrower scope', async () => {
    const fixture = await mediaScopeFixture()
    const client = await fixture.pool.connect()
    try {
      const capture = captureService(fixture.pool, fixture.binding)
      let currentBatch = fixture.batch
      for (let index = 0; index < 97; index++) {
        const edited = await capture.edit(currentBatch.id, randomUUID(), {
          expected_revision: currentBatch.revision,
          change: {
            kind: 'add_lot',
            label: `Byte capacity lot ${index}`,
            note: '',
            part_subject_id: null,
          },
        })
        validate('CaptureSnapshot', edited)
        currentBatch = edited as CaptureSnapshotDto
      }
      const allSubjects = currentBatch.lots.map((lot) => lot.id)
      assert.strictEqual(allSubjects.length, 100)
      await fixture.seedEvidence(allSubjects, 64)
      await readOnly(client)
      const narrow = await readMediaInputs(client, fixture.binding, fixture.batch.id, [
        fixture.firstLotId,
      ])
      assert.strictEqual(narrow.versions.length, 64)
      assert.ok(narrow.bytes.length < PUBLISHED_INPUT_MAX_BYTES)
      await expect(
        readMediaInputs(client, fixture.binding, fixture.batch.id, allSubjects),
      ).rejects.toSatisfy((value) => unavailable('capacity')(value) === true)
      const results = await readMediaInputScopeResults(client, fixture.binding, fixture.batch.id, [
        [fixture.firstLotId],
        allSubjects,
      ])
      assert.strictEqual(results[0].kind, 'ready')
      assert.deepEqual(results[1], { kind: 'blocked', code: 'media_input_capacity' })
    } finally {
      await rollback(client)
      client.release()
      await fixture.dispose()
    }
  })

  test('bulk handles support a union over 64 versions and retain exact independent subsets and empty binding', async () => {
    const fixture = await mediaScopeFixture()
    const caller = await fixture.pool.connect()
    try {
      const first = await fixture.seedEvidence([fixture.firstLotId], 32)
      const second = await fixture.seedEvidence([fixture.secondLotId], 33)
      await caller.query('BEGIN')
      await lockCaptureForInputs(caller, fixture.binding, fixture.batch.id)
      const handles = await lockMediaInputScopes(caller, fixture.binding, fixture.batch.id, [
        [fixture.firstLotId],
        [fixture.secondLotId],
        [fixture.emptyLotId],
      ])
      assert.deepEqual(
        handles.map((handle) => handle.versions.length),
        [32, 33, 0],
      )
      const commandIds: string[] = []
      for (const handle of handles) {
        const commandId = await insertScopeCommand(
          caller,
          fixture.binding,
          fixture.batch.id,
          handle.manifestDigest,
        )
        await handle.pinCommand(commandId)
        commandIds.push(commandId)
      }
      await caller.query('COMMIT')

      for (const [index, expected] of [first, second, []].entries()) {
        const pins = await fixture.pool.query(
          `SELECT version_id,encode(blob_digest,'hex') AS digest FROM media_command_pin
         WHERE command_id=$1 ORDER BY version_id`,
          [commandIds[index]],
        )
        assert.deepEqual(pins.rows, expectedPins(expected))
        const retained = await fixture.pool.query<{ manifest: string; digest: string }>(
          `SELECT convert_from(manifest_bytes,'UTF8') AS manifest,encode(manifest_digest,'hex') AS digest
         FROM media_command_binding WHERE command_id=$1`,
          [commandIds[index]],
        )
        assert.deepEqual(retained.rows, [
          { manifest: handles[index].manifest, digest: handles[index].manifestDigest },
        ])
      }
      const bindings = await fixture.pool.query(
        'SELECT count(*)::text AS count FROM media_command_binding',
      )
      assert.strictEqual(
        bindings.rows[0].count,
        '3',
        'An exact-empty scope still has retained command authority',
      )
    } finally {
      await rollback(caller)
      caller.release()
      await fixture.dispose()
    }
  })

  test('the complete globally sorted digest union is held before high-first scope handles are returned', async () => {
    const fixture = await mediaScopeFixture()
    const caller = await fixture.pool.connect()
    const blocker = await fixture.pool.connect()
    let reservation: Promise<unknown> | undefined
    try {
      const first = await fixture.seedEvidence([fixture.firstLotId])
      const second = await fixture.seedEvidence([fixture.secondLotId])
      const entries = [
        { subjectId: fixture.firstLotId, evidence: first[0] },
        { subjectId: fixture.secondLotId, evidence: second[0] },
      ].sort((left, right) => left.evidence.digest.localeCompare(right.evidence.digest))
      const [low, high] = entries
      await caller.query('BEGIN')
      const pid = await caller.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
      await lockCaptureForInputs(caller, fixture.binding, fixture.batch.id)
      await blocker.query('BEGIN')
      await lockBlob(blocker, high.evidence.digest)
      reservation = lockMediaInputScopes(caller, fixture.binding, fixture.batch.id, [
        [high.subjectId],
        [low.subjectId],
      ])

      let waiting = false
      for (let attempt = 0; attempt < 100; attempt++) {
        const state = await fixture.pool.query<{ wait_event: string }>(
          'SELECT wait_event FROM pg_stat_activity WHERE pid=$1',
          [pid.rows[0].pid],
        )
        if (state.rows[0].wait_event === 'advisory') {
          waiting = true
          break
        }
        await delay(20)
      }
      assert.strictEqual(
        waiting,
        true,
        'The reservation reaches the deliberately blocked high digest',
      )
      const coordinate = blobLockCoordinates(low.evidence.digest)
      const lowerLock = await fixture.pool.query(
        `SELECT 1 FROM pg_catalog.pg_locks
       WHERE pid=$1 AND locktype='advisory' AND granted
         AND classid=$2::oid AND objid=$3::oid AND objsubid=1`,
        [pid.rows[0].pid, coordinate.classId, coordinate.objectId],
      )
      assert.strictEqual(
        lowerLock.rowCount,
        1,
        'The lower digest must be held despite the high-first request order',
      )
      const noPins = await fixture.pool.query(
        'SELECT count(*)::text AS count FROM media_command_binding',
      )
      assert.strictEqual(noPins.rows[0].count, '0')
      await blocker.query('COMMIT')
      const handles = await reservation
      assert.strictEqual(Array.isArray(handles), true)
    } finally {
      await rollback(blocker)
      if (reservation) {
        await reservation.catch(() => undefined)
      }
      await rollback(caller)
      blocker.release()
      caller.release()
      await fixture.dispose()
    }
  })

  test('minimum reader grants permit archived settlement but deny human edits, media writes and pin creation', async () => {
    const fixture = await mediaScopeFixture()
    const administrator = await fixture.pool.connect()
    let reader: PoolClient | undefined
    try {
      await fixture.seedEvidence([fixture.firstLotId])
      await administrator.query('BEGIN')
      await lockCaptureForInputs(administrator, fixture.binding, fixture.batch.id)
      const [handle] = await lockMediaInputScopes(
        administrator,
        fixture.binding,
        fixture.batch.id,
        [[fixture.firstLotId]],
      )
      const commandId = await insertScopeCommand(
        administrator,
        fixture.binding,
        fixture.batch.id,
        handle.manifestDigest,
      )
      await handle.pinCommand(commandId)
      const unpinnedCommand = await insertScopeCommand(
        administrator,
        fixture.binding,
        fixture.batch.id,
        handle.manifestDigest,
      )
      await administrator.query('COMMIT')
      const runtime = await fixture.createReader()
      reader = await runtime.pool.connect()
      await readOnly(reader)
      const current = await readMediaInputs(reader, fixture.binding, fixture.batch.id, [
        fixture.firstLotId,
      ])
      const retained = await reader.query<{ manifest_bytes: Buffer }>(
        'SELECT manifest_bytes FROM media_command_binding WHERE command_id=$1',
        [commandId],
      )
      assert.deepEqual(retained.rows[0]?.manifest_bytes, current.bytes)
      await reader.query('COMMIT')
      await reader.query('BEGIN')
      await lockCaptureForInputs(reader, fixture.binding, fixture.batch.id, fixture.batch.revision)
      const [readHandle] = await lockMediaInputScopes(reader, fixture.binding, fixture.batch.id, [
        [fixture.firstLotId],
      ])
      await expect(readHandle.pinCommand(unpinnedCommand)).rejects.toMatchObject({ code: '42501' })
      await rollback(reader)

      for (const sql of [
        'UPDATE capture_subject SET label=label',
        'UPDATE capture_batch SET title=title',
        'INSERT INTO capture_note SELECT * FROM capture_note LIMIT 1',
        'INSERT INTO capture_selection SELECT * FROM capture_selection LIMIT 1',
        'INSERT INTO media_version SELECT * FROM media_version LIMIT 1',
        'UPDATE media_batch SET revision=revision',
        'INSERT INTO media_command_pin SELECT * FROM media_command_pin LIMIT 1',
      ]) {
        await expect(reader.query(sql)).rejects.toMatchObject({ code: '42501' })
      }
      await expect(
        reader.query('UPDATE capture_subject SET id=$1 WHERE id=$2', [
          randomUUID(),
          fixture.firstLotId,
        ]),
      ).rejects.toMatchObject({ code: '23000' })
      await captureService(fixture.pool, fixture.binding).edit(fixture.batch.id, randomUUID(), {
        expected_revision: fixture.batch.revision,
        change: { kind: 'batch', archived: true },
      })
      await reader.query('BEGIN')
      await expect(
        lockCaptureForInputs(reader, fixture.binding, fixture.batch.id),
      ).rejects.toSatisfy((value) => captureFailure('batch_archived')(value) === true)
      await rollback(reader)
      await reader.query('BEGIN')
      const settled = await lockCaptureForInputSettlement(reader, fixture.binding, fixture.batch.id)
      assert.strictEqual(settled.snapshot.archived, true)
      await reader.query('COMMIT')
    } finally {
      if (reader) {
        await rollback(reader)
        reader.release()
      }
      await rollback(administrator)
      administrator.release()
      await fixture.dispose()
    }
  })
})
