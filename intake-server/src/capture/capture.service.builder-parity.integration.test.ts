import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { validate, type CaptureSnapshotDto } from '@invimport/contracts'
import { captureSnapshot, nextCapture, type CaptureStep } from '@invimport/contracts/testing'
import { isolatedDatabase, seedAuthority } from '#test/support/database.ts'
import { captureService } from '#/capture/capture.service.ts'

useSystemClock()

describe('repository', () => {
  async function checked(value: Promise<unknown>): Promise<CaptureSnapshotDto> {
    const result = await value
    validate('CaptureSnapshot', result)
    return result as CaptureSnapshotDto
  }

  /**
   * The builder's read after `step`, holding the server's content but the builder's revisions and
   * cursor, so equality with the server's read checks only the event and revision model.
   */
  function predicted(before: CaptureSnapshotDto, step: CaptureStep, after: CaptureSnapshotDto) {
    return nextCapture(before, step, (stepped) => ({
      ...after,
      revision: stepped.revision,
      cursor: stepped.cursor,
      lots: after.lots.map((lot) => ({
        ...lot,
        revision: stepped.lots.find((each) => each.id === lot.id)?.revision ?? '1',
      })),
      parts: after.parts.map((part) => ({
        ...part,
        revision: stepped.parts.find((each) => each.id === part.id)?.revision ?? '1',
      })),
    }))
  }

  test('the Capture builders raise revisions and the stream head as the repository does', async () => {
    const db = await isolatedDatabase()
    try {
      const identity = await seedAuthority(db.pool)
      const config = {
        actorId: identity.actor,
        targetId: identity.target,
        targetContextId: identity.context,
      }
      const repo = captureService(db.pool, config)
      let read = await checked(repo.create(randomUUID(), { title: 'Test batch', note: '' }))
      // The builder's default is a new batch's read once the server's random identities and times
      // are swapped for the builder's; its revision, cursor, notes and defaults are compared as built.
      const built = captureSnapshot()
      // One transaction writes the batch and its creation note, on both sides.
      assert.strictEqual(read.notes[0]?.created_at, read.updated_at)
      assert.strictEqual(built.notes[0]?.created_at, built.updated_at)
      assert.deepEqual(
        {
          ...read,
          id: built.id,
          source_id: built.source_id,
          updated_at: built.updated_at,
          actor_id: built.actor_id,
          target_context_id: built.target_context_id,
          cursor: { ...read.cursor, stream_id: built.cursor.stream_id },
          notes: read.notes.map((each, index) => ({
            ...each,
            id: built.notes[index]?.id ?? each.id,
            actor_id: built.actor_id,
            created_at: built.notes[index]?.created_at ?? each.created_at,
          })),
        },
        built,
      )
      const edit = (change: object) =>
        checked(
          repo.edit(read.id, randomUUID(), {
            expected_revision: read.revision,
            change,
          } as Parameters<typeof repo.edit>[2]),
        )

      // Adding a lot: one edit, one event, one batch revision; the new lot starts at revision 1.
      for (const label of ['Packet A', 'Packet B']) {
        const after = await edit({ kind: 'add_lot', label, note: '', part_subject_id: null })
        assert.deepEqual(after, predicted(read, { events: 1, batch: 1 }, after))
        read = after
      }

      // An ordinary edit.
      let after = await edit({ kind: 'settings', title: 'Packets, sorted' })
      assert.strictEqual(after.title, 'Packets, sorted')
      assert.deepEqual(after, predicted(read, { events: 1, batch: 1 }, after))
      read = after

      // An observation commits an event and raises no revision.
      await repo.observe(read.id, randomUUID(), {
        id: randomUUID(),
        model: 'category',
        pk: '81',
        label: 'Diodes',
        mapping: { kind: 'category' },
        target_context_id: config.targetContextId,
        observed_at: new Date().toISOString(),
      })
      after = await checked(repo.read(read.id))
      assert.strictEqual(after.revision, read.revision)
      assert.deepEqual(after, predicted(read, { events: 1 }, after))
      read = after

      // One edit raising several revisions under one event: the batch and both lots it links.
      const [a, b] = read.lots.map((lot) => lot.id)
      after = await edit({
        kind: 'start_part',
        label: '1N4148 diode',
        lot_ids: [a, b],
        spec: {
          name: '1N4148 diode',
          category: {
            observation_id: read.observations[0].id,
            target_context_id: config.targetContextId,
            model: 'category',
            pk: '81',
          },
          parameters: [],
          manufacturer: null,
          supplier: null,
          tags: [],
        },
      })
      assert.strictEqual(after.parts.length, 1)
      assert.deepEqual(
        after,
        predicted(read, { events: 1, batch: 1, lots: { [a]: 1, [b]: 1 } }, after),
      )
      read = after

      // A Part edit raises the batch and the Part under one event.
      const part = read.parts[0].id
      after = await edit({ kind: 'part', id: part, label: '1N4148 small-signal diode' })
      assert.strictEqual(after.parts[0].revision, '2')
      assert.deepEqual(after, predicted(read, { events: 1, batch: 1, parts: { [part]: 1 } }, after))
    } finally {
      await db.dispose()
    }
  })
})
