import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { validate, type MediaEditDto, type MediaSnapshotDto } from '@invimport/contracts'
import { isolatedDatabase, seedAuthority } from '#test/support/database.ts'
import { captureService } from '#/capture/capture.service.ts'
import { editMedia } from '#/media/edit.service.ts'

useSystemClock()

describe('capture-groups', () => {
  test('bulk grouping, rename, notes and ungroup preserve evidence and reject partial moves', async () => {
    const db = await isolatedDatabase()
    const identity = await seedAuthority(db.pool)
    const binding = {
      actorId: identity.actor,
      targetId: identity.target,
      targetContextId: identity.context,
    }
    try {
      const batch = (await captureService(db.pool, binding).create(randomUUID(), {
        title: 'Groups',
        note: '',
      })) as { id: string }
      const evidenceIds = [randomUUID(), randomUUID()]
      for (const id of evidenceIds) {
        await db.pool.query(
          'INSERT INTO media_evidence(id,batch_id,label,actor_id) VALUES ($1,$2,$3,$4)',
          [id, batch.id, 'Original', identity.actor],
        )
      }
      let revision = '1'
      async function edit(change: MediaEditDto['change'], key = randomUUID()) {
        const value = await editMedia(db.pool, binding, batch.id, key, {
          expected_revision: revision,
          change,
        })
        validate('MediaSnapshot', value)
        const saved = value as MediaSnapshotDto
        revision = saved.revision
        return saved
      }
      let saved = await edit({ kind: 'group', label: 'Packet' })
      const groupId = saved.groups[0].id
      const instructionId = randomUUID()
      await db.pool.query(
        'INSERT INTO capture_instruction(id,batch_id,group_id,version,text,actor_id) VALUES($1,$2,$3,1,$4,$5)',
        [
          instructionId,
          batch.id,
          groupId,
          'One packet, keep separate from other packets',
          identity.actor,
        ],
      )
      saved = await edit({ kind: 'move_many', evidence_ids: evidenceIds, group_id: groupId })
      assert.ok(saved.evidence.every((evidence) => evidence.group_id === groupId))
      saved = await edit({ kind: 'rename_group', group_id: groupId, label: 'Front and back' })
      assert.strictEqual(saved.groups[0].label, 'Front and back')
      const noteKey = randomUUID()
      const noteInput = {
        expected_revision: revision,
        change: {
          kind: 'evidence_note' as const,
          evidence_id: evidenceIds[0],
          text: 'Read the reverse',
        },
      }
      saved = await edit(noteInput.change, noteKey)
      assert.deepEqual(await editMedia(db.pool, binding, batch.id, noteKey, noteInput), saved)
      await expect(
        editMedia(db.pool, binding, batch.id, noteKey, {
          ...noteInput,
          change: { ...noteInput.change, text: 'Changed payload' },
        }),
      ).rejects.toThrow(/payload_conflict/)
      await expect(
        editMedia(db.pool, binding, batch.id, randomUUID(), {
          expected_revision: noteInput.expected_revision,
          change: { kind: 'move_many', evidence_ids: evidenceIds, group_id: null },
        }),
      ).rejects.toThrow(/revision_conflict/)
      assert.strictEqual(
        saved.evidence.find((evidence) => evidence.id === evidenceIds[0])?.note?.text,
        'Read the reverse',
      )
      await expect(
        edit({ kind: 'move_many', evidence_ids: [evidenceIds[0], randomUUID()], group_id: null }),
      ).rejects.toThrow()
      const foreignBatch = (await captureService(db.pool, binding).create(randomUUID(), {
        title: 'Other',
        note: '',
      })) as { id: string }
      const foreignGroupId = randomUUID()
      await db.pool.query(
        'INSERT INTO media_group(id,batch_id,label,actor_id) VALUES($1,$2,$3,$4)',
        [foreignGroupId, foreignBatch.id, 'Foreign', identity.actor],
      )
      await expect(
        edit({ kind: 'move_many', evidence_ids: evidenceIds, group_id: foreignGroupId }),
      ).rejects.toThrow(/not_found/)
      const memberships = await db.pool.query(
        'SELECT count(*)::int AS count FROM media_group_selection WHERE batch_id=$1',
        [batch.id],
      )
      assert.strictEqual(memberships.rows[0].count, 2)
      const capturedBeforeUngroup = await captureService(db.pool, binding).read(batch.id)
      saved = await edit({ kind: 'ungroup', group_id: groupId })
      assert.strictEqual(saved.groups.length, 0)
      assert.strictEqual(saved.evidence.length, 2)
      assert.ok(saved.evidence.every((evidence) => evidence.group_id === null))
      assert.strictEqual(
        saved.evidence.find((evidence) => evidence.id === evidenceIds[0])?.note?.text,
        'Read the reverse',
      )
      await expect(
        edit({ kind: 'move_many', evidence_ids: evidenceIds, group_id: groupId }),
      ).rejects.toThrow()
      assert.strictEqual(
        (
          await db.pool.query('SELECT count(*)::int AS count FROM media_group WHERE batch_id=$1', [
            batch.id,
          ])
        ).rows[0].count,
        1,
      )
      assert.strictEqual(
        (
          await db.pool.query(
            'SELECT id FROM capture_instruction WHERE batch_id=$1 AND group_id=$2',
            [batch.id, groupId],
          )
        ).rows[0].id,
        instructionId,
      )
      const { transaction } = await import('#/db/database.ts')
      const { lockCaptureForOperatorCommand } = await import('#/capture/capture.service.ts')
      const { recordInstruction } = await import('#/capture/operator-commands.service.ts')
      await expect(
        transaction(db.pool, async (client) => {
          const scope = await lockCaptureForOperatorCommand(
            client,
            binding,
            batch.id,
            capturedBeforeUngroup.revision,
          )
          const input = {
            expected_revision: capturedBeforeUngroup.revision,
            group_id: groupId,
            text: 'Unsaved stale group draft',
          }
          await recordInstruction(client, scope, input)
          await scope.commit(input)
        }),
      ).rejects.toThrow(/group_not_found/)
      assert.strictEqual(
        (
          await db.pool.query(
            'SELECT count(*)::int AS count FROM capture_instruction WHERE batch_id=$1 AND group_id=$2',
            [batch.id, groupId],
          )
        ).rows[0].count,
        1,
      )
      const capture = captureService(db.pool, binding)
      const current = await capture.read(batch.id)
      await capture.edit(batch.id, randomUUID(), {
        expected_revision: current.revision,
        change: { kind: 'batch', archived: true },
      })
      await expect(
        edit({ kind: 'evidence_note', evidence_id: evidenceIds[0], text: 'Blocked' }),
      ).rejects.toThrow(/batch_archived/)
      await expect(
        db.pool.query('UPDATE media_group_history SET label=$1 WHERE batch_id=$2', [
          'Changed',
          batch.id,
        ]),
      ).rejects.toThrow(/immutable/)
    } finally {
      await db.dispose()
    }
  })
})
