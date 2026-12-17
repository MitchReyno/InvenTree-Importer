import { useSystemClock } from '#test/support/clocks.ts'
// The synthetic lead's lots too large for one identity, within the envelope limit.
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { syntheticLeadTurn } from '#/agents/session/synthetic-lead.ts'
import {
  batchView,
  citedIn,
  deliveredNotice,
  EMPTY_BATCH,
  leadInput,
  legacyNotice,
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

  test('a capped /6 lot waiting for Undo states nothing and fetches nothing on an unchanged turn', async () => {
    await withCwd(async (cwd) => {
      const photos = notedPhotos(
        Array.from({ length: 99 }, () => LONG_MARKING),
        'abcd',
      )
      const second = pinned('2', '')
      // The second photo's one reading is removed before publication, and stays removed. `/6`
      // fetches each cited note, so a turn that selected differently would fetch.
      let removed = false
      let fetchFails = false
      let removedReading = ''
      const {
        call: scripts,
        proposals,
        server,
      } = scripted([], [batchView(), batchView()], [], {
        notes: notesOf(photos),
        labels: { [second.versionId]: `Photo 2: ${LONG_MARKING}` },
      })
      const call = removing(
        viewing(
          async (tool, args) => {
            if (fetchFails && tool === 'fetch_evidence') {
              return TOOL_FAILED
            }
            const reply = await scripts(tool, args)
            if (tool === 'record_observation' && args.evidence_version_id === second.versionId) {
              removedReading = String(reply.id)
            }
            removed ||= tool === 'propose_lot'
            return reply
          },
          server,
          () => {
            if (removed) {
              withdraw(server, removedReading)
            }
            return batchView('1')
          },
        ),
        second.versionId,
        () => removed && !fetchFails,
      )
      await syntheticLeadTurn(call, leadInput([...photos, second], 6), cwd, [])
      const stated = proposals.length
      assert.strictEqual(stated, 1)
      assert.deepEqual((await saved(cwd)).pending, [lotId])

      fetchFails = true
      await syntheticLeadTurn(call, leadInput([...photos, second], 6), cwd, [])

      assert.strictEqual(proposals.length, stated)
      assert.deepEqual((await saved(cwd)).pending, [lotId])
    })
  })

  test('a capped /7 lot whose only count is on its newest reading states that count', async () => {
    await withCwd(async (cwd) => {
      const photos = notedPhotos(
        Array.from({ length: 99 }, () => LONG_MARKING),
        'abcd',
      )
      const counted = pinned('e', '')
      const {
        call: scripts,
        proposals,
        server,
      } = scripted([], [EMPTY_BATCH], [], {
        notes: notesOf(photos),
        labels: { [counted.versionId]: `Photo 5: ${LONG_MARKING} ×9` },
      })
      const call = viewing(scripts, server, () => LOT_PAGE)

      await syntheticLeadTurn(call, leadInput([...photos, counted]), cwd, [])

      const identity = proposals[0]
      assert.ok(citedIn(identity).length < 100)
      assert.strictEqual((identity.quantity as { value: string }).value, '9')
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

  test('a capped /6 lot sends its due estimate after Undo restores the counted photo', async () => {
    await withCwd(async (cwd) => {
      const photos = notedPhotos(
        Array.from({ length: 99 }, () => LONG_MARKING),
        'abcd',
      )
      const counted = pinned('e', '')
      let removed = false
      let countedReading = ''
      const {
        call: scripts,
        proposals,
        server,
      } = scripted([], [batchView(), batchView()], [], {
        notes: notesOf(photos),
        labels: { [counted.versionId]: `Photo 5: ${LONG_MARKING} ×7` },
      })
      const call = removing(
        viewing(
          async (tool, args) => {
            const reply = await scripts(tool, args)
            if (tool === 'record_observation' && args.evidence_version_id === counted.versionId) {
              countedReading = String(reply.id)
            }
            return reply
          },
          server,
          () => {
            if (!removed) {
              return batchView('1')
            }
            const ids = [...server.observations.keys()].filter((id) => id !== countedReading)
            return {
              ok: true,
              batch: {
                revision: '6',
                lots: [{ id: lotId, observation_set_version: '2', observation_ids: ids }],
                observations: ids.map((id) => ({ id, operator_edited: false })),
              },
            }
          },
        ),
        counted.versionId,
        () => removed,
      )
      const quantities = () =>
        proposals.flatMap((proposal) =>
          'quantity' in proposal ? [(proposal.quantity as { value: string }).value] : [],
        )
      await syntheticLeadTurn(call, leadInput([...photos, counted], 6), cwd, [])
      assert.deepEqual(quantities(), ['7'])

      removed = true
      await syntheticLeadTurn(call, leadInput([...photos, counted], 6), cwd, [legacyNotice()])
      assert.deepEqual((await saved(cwd)).pending, [lotId])

      removed = false
      await syntheticLeadTurn(call, leadInput([...photos, counted], 6), cwd, [])

      assert.deepEqual(quantities(), ['7', '7'])
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('a /6 note that cannot be read for a reading the limits leave out does not stop the lot', async () => {
    await withCwd(async (cwd) => {
      const photos = notedPhotos(
        Array.from({ length: 100 }, () => LONG_MARKING),
        'abcd',
      )
      const tail = photos.at(-1)!
      let formed = false
      const {
        call: scripts,
        proposals,
        server,
      } = scripted([], [batchView(), batchView()], [], {
        notes: notesOf(photos),
      })
      const call = viewing(
        async (tool, args) => {
          if (formed && tool === 'fetch_evidence' && args.version_id === tail.versionId) {
            return TOOL_FAILED
          }
          const reply = await scripts(tool, args)
          formed ||= tool === 'propose_lot'
          return reply
        },
        server,
        () => batchView('1'),
      )

      await syntheticLeadTurn(call, leadInput(photos, 6), cwd, [])

      assert.strictEqual(proposals.length, 1)
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('a /6 note that cannot be read for a reading the identity would cite keeps the lot pending', async () => {
    await withCwd(async (cwd) => {
      const photos = notedPhotos(
        Array.from({ length: 100 }, () => LONG_MARKING),
        'abcd',
      )
      const head = photos[0]
      let formed = false
      const {
        call: scripts,
        proposals,
        server,
      } = scripted([], [batchView(), batchView()], [], {
        notes: notesOf(photos),
      })
      const call = viewing(
        async (tool, args) => {
          if (formed && tool === 'fetch_evidence' && args.version_id === head.versionId) {
            return TOOL_FAILED
          }
          const reply = await scripts(tool, args)
          formed ||= tool === 'propose_lot'
          return reply
        },
        server,
        () => batchView('1'),
      )

      await expect(syntheticLeadTurn(call, leadInput(photos, 6), cwd, [])).rejects.toThrow(
        /synthetic_note_unread/,
      )

      assert.strictEqual(proposals.length, 0)
      assert.deepEqual((await saved(cwd)).pending, [lotId])
    })
  })

  test('a capped /6 label-only lot whose fallback note is removed sends its estimate after Undo', async () => {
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
        proposals,
        server,
      } = scripted([], [batchView(), batchView()], [], {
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
        viewing(scripts, server, () => ({
          ok: true,
          batch: {
            revision: '3',
            lots: [
              { id: lotId, observation_set_version: version },
              { id: otherLot, observation_set_version: '1' },
            ],
          },
        })),
        sealed.versionId,
        () => removed,
      )
      const quantities = () =>
        proposals.flatMap((proposal) =>
          'quantity' in proposal ? [(proposal.quantity as { value: string }).value] : [],
        )
      await syntheticLeadTurn(call, leadInput([counted, sealed], 6), cwd, [])
      assert.deepEqual(quantities(), ['7'])

      // Seventy uncounted photos extend the lot past the citation budget as the fallback note's
      // photo is removed.
      removed = true
      version = '2'
      await syntheticLeadTurn(
        call,
        leadInput([counted, sealed], 6),
        cwd,
        later.map(deliveredNotice),
      )
      assert.ok((await saved(cwd)).pending.includes(lotId))

      removed = false
      await syntheticLeadTurn(call, leadInput([counted, sealed], 6), cwd, [])

      assert.deepEqual(quantities(), ['7', '7'])
    })
  })

  test('a capped /6 lot whose other photo a note check finds removed keeps its estimate', async () => {
    await withCwd(async (cwd) => {
      const counted = pinned('1', 'LED 0603 red ×7')
      const other = pinned('2', 'LED 0603 red')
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
        proposals,
        server,
      } = scripted([], [batchView(), batchView()], [], {
        notes: { [counted.versionId]: counted.note, [other.versionId]: other.note },
        labels: Object.fromEntries(
          later.map((photo, index) => [photo.versionId, `Photo ${index + 3}: ${spaced}`]),
        ),
      })
      // Review removes the other photo after the lead reads the batch, so only its note check
      // finds out.
      const call = removing(
        viewing(scripts, server, () => batchView(version)),
        other.versionId,
        () => removed,
      )
      const quantities = () =>
        proposals.flatMap((proposal) =>
          'quantity' in proposal ? [(proposal.quantity as { value: string }).value] : [],
        )
      await syntheticLeadTurn(call, leadInput([counted, other], 6), cwd, [])
      assert.deepEqual(quantities(), ['7'])

      version = '2'
      removed = true
      await syntheticLeadTurn(call, leadInput([counted, other], 6), cwd, later.map(deliveredNotice))

      assert.deepEqual(quantities(), ['7', '7'])
    })
  })
})
