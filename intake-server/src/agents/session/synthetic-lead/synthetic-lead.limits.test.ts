import { useSystemClock } from '#test/support/clocks.ts'
// The synthetic lead's lots too large for one identity, within the envelope limit.
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { syntheticLeadTurn } from './synthetic-lead.ts'
import {
  fetches,
  labelled,
  leadOn,
  photo,
  proposesLot,
} from '#test/support/synthetic-lead-batch.ts'
import {
  citedIn,
  deliveredNotice,
  EMPTY_BATCH,
  leadInput,
  LOT_PAGE,
  lotId,
  page,
  type Photo,
  pinned,
  removing,
  saved,
  scripted,
  type ServerState,
  TOOL_FAILED,
  viewing,
  withCwd,
} from '#test/support/synthetic-lead-world.ts'

useSystemClock()

describe('synthetic-lead.limits', () => {
  const notesOf = (photos: Photo[]) =>
    Object.fromEntries(photos.map((photo) => [photo.versionId, photo.note]))

  const LONG_MARKING = `LED 0603 red ${'x'.repeat(226)}`

  /**
   * Photos with sealed notes holding `markings`, as many to a note as its 8192 characters take, one
   * photo per digit of `digits`.
   */
  function notedPhotos(markings: string[], digits: string): Photo[] {
    const notes: string[][] = [[]]
    for (const marking of markings) {
      if ([...notes.at(-1)!, marking].join('; ').length > 8192) {
        notes.push([])
      }
      notes.at(-1)!.push(marking)
    }
    assert.ok(notes.length <= digits.length)
    return notes.map((items, index) => pinned(digits[index], items.join('; ')))
  }

  /** Takes a removed photo's reading out of what the server lists. */
  function withdraw(server: ServerState, id: string) {
    server.observations.delete(id)
    for (const [lot, members] of server.members) {
      server.members.set(
        lot,
        members.filter((member) => member !== id),
      )
    }
  }

  test('a lot too large for one identity cites its readings within the envelope limit', async () => {
    await withCwd(async (cwd) => {
      // A hundred long markings, each its own reading in one lot, from sealed notes.
      const photos = notedPhotos(
        Array.from({ length: 100 }, () => LONG_MARKING),
        'abcd',
      )
      const {
        call: scripts,
        proposals,
        server,
      } = scripted([], [EMPTY_BATCH], [], {
        notes: notesOf(photos),
      })
      const call = viewing(scripts, server, () => LOT_PAGE)

      await syntheticLeadTurn(call, leadInput(photos), cwd, [])

      const large = proposals[0]
      const cited = citedIn(large)
      assert.ok(cited.length > 0 && cited.length < 100)
      // The proposal leaves room for the sealed envelope around it.
      assert.ok(Buffer.byteLength(JSON.stringify(large)) < 30 * 1024)
    })
  })

  test('a lot of a hundred short readings from one note cites 99, paying for the note once', async () => {
    await withCwd(async (cwd) => {
      const photos = notedPhotos(
        Array.from({ length: 100 }, () => 'LED 0603 red'),
        'a',
      )
      const {
        call: scripts,
        proposals,
        server,
      } = scripted([], [EMPTY_BATCH], [], {
        notes: notesOf(photos),
      })
      const call = viewing(scripts, server, () => LOT_PAGE)

      await syntheticLeadTurn(call, leadInput(photos), cwd, [])

      assert.strictEqual(citedIn(proposals[0]).length, 99)
    })
  })

  test('a capped lot whose only count is on its newest reading states that count', async () => {
    await withCwd(async (cwd) => {
      const photos = notedPhotos(
        Array.from({ length: 99 }, () => LONG_MARKING),
        'abcd',
      )
      const counted = pinned('e', '')
      const {
        call: scripts,
        proposals,
        facts,
        server,
      } = scripted([], [EMPTY_BATCH], [], {
        notes: notesOf(photos),
        labels: { [counted.versionId]: `Photo 5: ${LONG_MARKING} ×9` },
      })
      const call = viewing(scripts, server, () => LOT_PAGE)

      await syntheticLeadTurn(call, leadInput([...photos, counted]), cwd, [])

      const identity = proposals[0]
      assert.ok(citedIn(identity).length < 100)
      assert.strictEqual((facts[0].quantity as { value: string }).value, '9')
    })
  })

  test('a capped lot waiting for Undo keeps what it cites on an unchanged turn', async () => {
    await withCwd(async (cwd) => {
      // Spacing makes a reading long without changing the marking that groups it.
      const long = `LED${' '.repeat(3000)}0603 red`
      const [first, second] = [pinned('1', ''), pinned('2', '')]
      const sealed = pinned('3', 'Resistor 10k')
      const longPhotos = notedPhotos(
        Array.from({ length: 10 }, () => long),
        '56789',
      )
      const photos = [first, second, sealed, ...longPhotos]
      const otherLot = randomUUID()
      let unreadable = true
      let removed = false
      let removedReading = ''
      let version = '1'
      const {
        call: scripts,
        proposals,
        server,
      } = scripted([], [EMPTY_BATCH], [], {
        lotReplies: [
          { ok: true, id: lotId, revision: '3' },
          { ok: true, id: otherLot, revision: '3' },
        ],
        notes: { [sealed.versionId]: sealed.note, ...notesOf(longPhotos) },
        labels: {
          [first.versionId]: 'Photo 1: LED 0603 red',
          [second.versionId]: 'Photo 2: LED 0603 red',
        },
      })
      const call = removing(
        viewing(
          async (tool, args) => {
            // The long photos cannot be read at first, so their readings are new on a later turn.
            const isLong = longPhotos.some((photo) => photo.versionId === args.version_id)
            if (unreadable && tool === 'fetch_evidence' && isLong) {
              return TOOL_FAILED
            }
            const reply = await scripts(tool, args)
            if (tool === 'record_observation' && args.evidence_version_id === second.versionId) {
              removedReading = String(reply.id)
            }
            return reply
          },
          server,
          () => {
            if (removed) {
              withdraw(server, removedReading)
            }
            return page('5', [
              { kind: 'lot', lot_id: lotId, observation_set_version: version },
              { kind: 'lot', lot_id: otherLot, observation_set_version: '1' },
            ])
          },
        ),
        second.versionId,
        () => removed,
      )
      await expect(syntheticLeadTurn(call, leadInput(photos), cwd, [])).rejects.toThrow()
      assert.strictEqual(proposals.filter((proposal) => proposal.subject_id === lotId).length, 1)

      // The long readings extend the lot past the citation budget as the second photo is removed.
      unreadable = false
      removed = true
      version = '2'
      await syntheticLeadTurn(call, leadInput(photos), cwd, [])
      assert.deepEqual((await saved(cwd)).pending, [lotId])
      const stated = proposals.length

      await syntheticLeadTurn(call, leadInput(photos), cwd, [])

      assert.strictEqual(proposals.length, stated)
      assert.deepEqual((await saved(cwd)).pending, [lotId])
    })
  })

  test('a capped lot states its count again after Undo restores the counted photo', async () => {
    await withCwd(async (cwd) => {
      const noted = notedPhotos(
        Array.from({ length: 99 }, () => LONG_MARKING),
        'abcd',
      ).map((each, index) => photo(index + 1, each.note))
      const counted = labelled(9, `${LONG_MARKING} ×7`)
      const { batch, turn } = leadOn([...noted, counted], cwd)
      await turn()
      assert.deepEqual(batch.estimates(), ['7'])

      batch.removeEvidence(counted.evidenceId)
      await turn()
      assert.strictEqual((await saved(cwd)).pending.length, 1)

      batch.restoreEvidence(counted.evidenceId)
      await turn()

      assert.deepEqual(batch.estimates(), ['7', '7'])
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  /**
   * A lot of a hundred readings from photo labels, one more than an identity cites with a note, the
   * last alone on its photo; then a photo whose note the lot can cite.
   */
  const labelOnly = () => [
    ...Array.from({ length: 33 }, (_, index) =>
      labelled(index + 1, 'LED 0603 red; LED 0603 red; LED 0603 red'),
    ),
    labelled(34, 'LED 0603 red'),
    photo(35, 'Resistor 10k'),
  ]

  test('a photo that cannot be read for a reading the limits leave out does not stop the lot', async () => {
    await withCwd(async (cwd) => {
      const photos = labelOnly()
      const { batch, turn } = leadOn(photos, cwd)
      batch.reviewBefore(proposesLot, () => batch.failWhile(fetches(photos[33])))

      await turn()

      assert.deepEqual(batch.published(), ['identity L1', 'identity L2'])
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('a photo that cannot be read for a reading the identity would cite keeps the lot pending', async () => {
    await withCwd(async (cwd) => {
      const photos = labelOnly()
      const { batch, turn } = leadOn(photos, cwd)
      batch.reviewBefore(proposesLot, () => batch.failWhile(fetches(photos[0])))

      await expect(turn()).rejects.toThrow(/synthetic_note_unread/)

      assert.deepEqual(batch.published(), [])
      assert.strictEqual((await saved(cwd)).pending.length, 2)
    })
  })

  test('a capped label-only lot whose fallback note is removed states its count after Undo', async () => {
    await withCwd(async (cwd) => {
      // Spacing makes a label long without changing the marking that groups it.
      const spaced = `LED${' '.repeat(230)}0603 red`
      const counted = pinned('1', '')
      const sealed = pinned('2', 'Resistor 10k')
      const later = Array.from({ length: 70 }, () => ({
        evidenceId: randomUUID(),
        versionId: randomUUID(),
      }))
      const otherLot = randomUUID()
      let removed = false
      let version = '1'
      const {
        call: scripts,
        facts,
        server,
      } = scripted([], [EMPTY_BATCH], [], {
        lotReplies: [
          { ok: true, id: lotId, revision: '3' },
          { ok: true, id: otherLot, revision: '3' },
        ],
        notes: { [sealed.versionId]: sealed.note },
        labels: {
          [counted.versionId]: 'Photo 1: LED 0603 red ×7',
          ...Object.fromEntries(
            later.map((photo, index) => [photo.versionId, `Photo ${index + 3}: ${spaced}`]),
          ),
        },
      })
      const call = removing(
        viewing(scripts, server, () =>
          page('3', [
            { kind: 'lot', lot_id: lotId, observation_set_version: version },
            { kind: 'lot', lot_id: otherLot, observation_set_version: '1' },
          ]),
        ),
        sealed.versionId,
        () => removed,
      )
      const quantities = () => facts.map((each) => (each.quantity as { value: string }).value)
      await syntheticLeadTurn(call, leadInput([counted, sealed]), cwd, [])
      assert.deepEqual(quantities(), ['7'])

      // Seventy uncounted photos extend the lot past the citation budget as the fallback note's
      // photo is removed.
      removed = true
      version = '2'
      await syntheticLeadTurn(call, leadInput([counted, sealed]), cwd, later.map(deliveredNotice))
      assert.ok((await saved(cwd)).pending.includes(lotId))

      removed = false
      await syntheticLeadTurn(call, leadInput([counted, sealed]), cwd, [])

      assert.deepEqual(quantities(), ['7', '7'])
    })
  })

  test('a capped lot whose other photo a note check finds removed keeps its count', async () => {
    await withCwd(async (cwd) => {
      const counted = pinned('1', 'LED 0603 red ×7')
      const other = pinned('2', '')
      // Spacing makes a label long without changing the marking that groups it.
      const spaced = `LED${' '.repeat(230)}0603 red`
      const later = Array.from({ length: 90 }, () => ({
        evidenceId: randomUUID(),
        versionId: randomUUID(),
      }))
      let version = '1'
      let removed = false
      const {
        call: scripts,
        facts,
        server,
      } = scripted([], [EMPTY_BATCH], [], {
        notes: { [counted.versionId]: counted.note },
        labels: {
          [other.versionId]: 'Photo 2: LED 0603 red',
          ...Object.fromEntries(
            later.map((photo, index) => [photo.versionId, `Photo ${index + 3}: ${spaced}`]),
          ),
        },
      })
      // Review removes the other photo after the lead reads the extended lot, so only its note
      // check finds out.
      let extended = false
      const served = removing(
        viewing(scripts, server, () =>
          page('3', [{ kind: 'lot', lot_id: lotId, observation_set_version: version }]),
        ),
        other.versionId,
        () => removed,
      )
      const call: typeof scripts = async (tool, args) => {
        const reply = await served(tool, args)
        extended ||= version === '2' && tool === 'propose_lot'
        removed ||= extended && tool === 'read_batch'
        return reply
      }
      const quantities = () => facts.map((each) => (each.quantity as { value: string }).value)
      await syntheticLeadTurn(call, leadInput([counted, other]), cwd, [])
      assert.deepEqual(quantities(), ['7'])

      version = '2'
      await syntheticLeadTurn(call, leadInput([counted, other]), cwd, later.map(deliveredNotice))

      assert.ok(removed)
      assert.deepEqual(quantities(), ['7', '7'])
    })
  })
})
