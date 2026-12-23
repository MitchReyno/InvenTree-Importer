import { useSystemClock } from '#test/support/clocks.ts'
// The synthetic lead when Review removes a photo, and after Undo restores it.
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { syntheticLeadTurn } from './synthetic-lead.ts'
import {
  batchView,
  citedIn,
  deliveredNotice,
  EMPTY_BATCH,
  FETCHED,
  leadInput,
  LOT_PAGE,
  lotId,
  noteIdOf,
  page,
  type Photo,
  PHOTO,
  pinned,
  removing,
  type Reply,
  saved,
  scripted,
  STALE,
  TOOL_FAILED,
  viewing,
  withCwd,
} from '#test/support/synthetic-lead-world.ts'
import * as server from '#test/support/synthetic-lead-batch.ts'
import type { Call } from '#test/support/synthetic-lead-batch.ts'

useSystemClock()

describe('synthetic-lead.removal', () => {
  /** Gives each accepted proposal an id, kept by the lot it is for. */
  function identified(scripts: Call, ids: Map<string, string>): Call {
    return async (tool, args) => {
      const reply = await scripts(tool, args)
      if (tool !== 'propose' || !reply.ok) {
        return reply
      }
      const id = randomUUID()
      ids.set(String((args.proposal as { subject_id: string }).subject_id), id)
      return { ...reply, id }
    }
  }

  test('an observation whose photo was removed before placement joins a lot after Undo', async () => {
    await withCwd(async (cwd) => {
      const removedView: Reply = {
        exact: true,
        ok: true,
        brief: { revision: '6', entries: [], next_page_token: null },
      }
      const { call, lotCalls, proposals, tools } = scripted(
        [removedView, page('7'), LOT_PAGE],
        [EMPTY_BATCH],
        [],
        { lotReplies: [STALE] },
      )
      const recorded = () => tools.filter((tool) => tool === 'record_observation').length
      await syntheticLeadTurn(call, leadInput(), cwd, [])
      assert.strictEqual(lotCalls.length, 1)

      // Undo restored the photo, so the next read lists its observation again.
      await syntheticLeadTurn(call, leadInput(), cwd, [])

      assert.strictEqual(recorded(), 1)
      assert.deepEqual(lotCalls[1].observation_ids, lotCalls[0].observation_ids)
      assert.strictEqual(proposals.length, 1)
    })
  })

  test('a photo refused as removed when fetched is read after Undo restores it', async () => {
    await withCwd(async (cwd) => {
      const { call, lotCalls, tools } = scripted([LOT_PAGE], [EMPTY_BATCH, EMPTY_BATCH], [], {
        fetchReplies: [{ ok: false, error: 'media_evidence_removed' }],
      })
      await syntheticLeadTurn(call, leadInput(), cwd, [])
      assert.strictEqual(lotCalls.length, 0)
      assert.strictEqual((await saved(cwd)).examined.includes(PHOTO.versionId), false)

      await syntheticLeadTurn(call, leadInput(), cwd, [])

      assert.strictEqual(tools.filter((tool) => tool === 'record_observation').length, 1)
      assert.strictEqual(lotCalls.length, 1)
    })
  })

  for (const { mode, undo } of [
    { mode: 6, undo: 'before its next other call' },
    { mode: 6, undo: 'after the turn' },
    { mode: 7, undo: 'before its next other call' },
    { mode: 7, undo: 'after the turn' },
  ] as const) {
    test(`a /${mode} photo delivered, then removed before its fetch, is read once Undo comes ${undo}`, async () => {
      await withCwd(async (cwd) => {
        const [sealed, late] = [
          server.photo(1, 'LED 0603 red ×5'),
          server.photo(2, 'Crystal 16 MHz ×7'),
        ]
        const batch = server.leadBatch(mode, [sealed, late])
        const input = server.leadInput([sealed], mode)
        const turn = () => server.leadTurn(batch, input, cwd, syntheticLeadTurn)
        await turn()
        batch.deliver(late)
        batch.reviewBefore(
          (tool, args) => tool === 'fetch_evidence' && args.version_id === late.versionId,
          () => {
            batch.removeEvidence(late.evidenceId)
            if (undo === 'before its next other call') {
              batch.reviewBefore(
                (tool) => tool !== 'fetch_evidence',
                () => batch.restoreEvidence(late.evidenceId),
              )
            }
          },
        )

        await turn()

        // The delivery is acknowledged, unread; only Undo's own notice names the photo now.
        assert.strictEqual(batch.summary().observations.length, 1)
        if (undo === 'after the turn') {
          batch.restoreEvidence(late.evidenceId)
        }
        // The runtime wakes the lead while its inbox holds anything.
        while (batch.pendingInbox().length) {
          await turn()
        }

        assert.deepEqual(batch.summary().observations, [
          'photo1#LED 0603 red',
          'photo2#Crystal 16 MHz',
        ])
        assert.strictEqual(batch.summary().lots.length, 2)
      })
    })
  }

  test('a photo refused as removed mid-recording places none of its items until Undo', async () => {
    await withCwd(async (cwd) => {
      const photo: Photo = { ...PHOTO, note: 'LED 0603 red ×5; Crystal 16 MHz' }
      const crystalLot = randomUUID()
      const both = page('5', [
        { kind: 'lot', lot_id: lotId, observation_set_version: '1' },
        { kind: 'lot', lot_id: crystalLot, observation_set_version: '1' },
      ])
      const { call, lotCalls, proposals, tools } = scripted(
        [both],
        [EMPTY_BATCH, EMPTY_BATCH, EMPTY_BATCH],
        [],
        {
          recordReplies: [
            { ok: true, id: randomUUID(), revision: '2' },
            { ok: false, error: 'media_evidence_removed' },
          ],
          lotReplies: [
            { ok: true, id: lotId, revision: '3' },
            { ok: true, id: crystalLot, revision: '3' },
          ],
          notes: { [photo.versionId]: photo.note },
        },
      )
      await syntheticLeadTurn(call, leadInput([photo]), cwd, [])
      assert.strictEqual(lotCalls.length, 0)

      await syntheticLeadTurn(call, leadInput([photo]), cwd, [])

      // The first item is not recorded again; the refused one is recorded once more.
      assert.strictEqual(tools.filter((tool) => tool === 'record_observation').length, 3)
      assert.strictEqual(lotCalls.length, 2)
      assert.strictEqual(proposals.length, 2)
    })
  })

  test('a photo the /6 note check finds removed forms no lot until Undo', async () => {
    await withCwd(async (cwd) => {
      const { call, lotCalls, tools } = scripted(
        [batchView('1'), batchView('1')],
        [batchView(), batchView(), batchView(), batchView()],
        [],
        { fetchReplies: [FETCHED, { ok: false, error: 'media_evidence_removed' }] },
      )
      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])
      assert.strictEqual(lotCalls.length, 0)

      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

      assert.strictEqual(tools.filter((tool) => tool === 'record_observation').length, 1)
      assert.strictEqual(lotCalls.length, 1)
      assert.strictEqual(lotCalls[0].estimated_quantity, '5')
    })
  })

  test('a lot whose only photo is removed before its identity waits, and is published after Undo', async () => {
    await withCwd(async (cwd) => {
      // The photo is removed once its lot forms, so the publication read lists no observation.
      const removedView: Reply = {
        exact: true,
        ok: true,
        brief: {
          revision: '4',
          entries: [
            { kind: 'lot', lot_id: lotId, observation_set_version: '1', observation_ids: [] },
          ],
          next_page_token: null,
        },
      }
      const { call: scripts, proposals, tools } = scripted([removedView, LOT_PAGE, LOT_PAGE])
      const recorded = () => tools.filter((tool) => tool === 'record_observation').length
      let removed = false
      const call = removing(
        async (tool, args) => {
          const reply = await scripts(tool, args)
          removed ||= tool === 'propose_lot'
          return reply
        },
        PHOTO.versionId,
        () => removed,
      )

      await syntheticLeadTurn(call, leadInput(), cwd, [])
      assert.strictEqual(proposals.length, 0)
      assert.deepEqual((await saved(cwd)).pending, [lotId])

      // Undo restored the photo, so the next read lists its observation in the lot again.
      removed = false
      await syntheticLeadTurn(call, leadInput(), cwd, [])

      assert.strictEqual(recorded(), 1)
      assert.strictEqual(proposals.length, 1)
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('a lot with one photo removed publishes the rest, then all of it after Undo', async () => {
    await withCwd(async (cwd) => {
      // Only the kept photo gives a count.
      const [first, second] = [pinned('1', 'LED 0603 red ×7'), pinned('2', 'LED 0603 red')]
      const [kept, hidden] = [randomUUID(), randomUUID()]
      // The second photo is removed before publication: neither the lot nor the brief lists its
      // observation.
      const partial = page('5', [
        { kind: 'lot', lot_id: lotId, observation_set_version: '1', observation_ids: [kept] },
        { kind: 'observation', observation: { id: kept, revision: '2' } },
      ])
      const {
        call: scripts,
        proposals,
        facts,
      } = scripted([partial, LOT_PAGE, LOT_PAGE], [EMPTY_BATCH], [], {
        recordReplies: [
          { ok: true, id: kept, revision: '2' },
          { ok: true, id: hidden, revision: '2' },
        ],
        notes: { [first.versionId]: first.note, [second.versionId]: second.note },
      })
      let removed = false
      const call = removing(
        async (tool, args) => {
          const reply = await scripts(tool, args)
          removed ||= tool === 'propose_lot'
          return reply
        },
        second.versionId,
        () => removed,
      )

      await syntheticLeadTurn(call, leadInput([first, second]), cwd, [])
      assert.deepEqual(citedIn(proposals[0]), [kept])
      assert.deepEqual((await saved(cwd)).pending, [lotId])

      removed = false
      await syntheticLeadTurn(call, leadInput([first, second]), cwd, [])

      // The new identity replaces the first, so it keeps the kept photo's reading, note and count.
      assert.strictEqual(proposals.length, 2)
      assert.deepEqual(citedIn(proposals[1]).sort(), [kept, hidden].sort())
      const notes = (proposals[1].sources as { note_id: string }[]).map((source) => source.note_id)
      assert.deepEqual(notes.sort(), [noteIdOf(first), noteIdOf(second)].sort())
      assert.deepEqual(facts.at(-1)!.quantity, {
        value: '7',
        basis: 'label · same item in 2 photos',
        confidence: 'medium',
        sources: (proposals[1].sources as { note_id: string }[]).map((source) => ({
          kind: 'note',
          note_id: source.note_id,
        })),
      })
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('a /6 reading whose photo the note check finds removed waits for Undo', async () => {
    await withCwd(async (cwd) => {
      // No count, so the lot is proposed without a read just before it.
      const photo: Photo = { ...PHOTO, note: 'LED 0603 red' }
      const { call: scripts, proposals } = scripted(
        [batchView('1'), batchView('1'), batchView('1')],
        [batchView()],
        [],
        { notes: { [photo.versionId]: photo.note } },
      )
      // The read still lists the observation, but its photo is removed before the note check.
      let fetches = 0
      const call: typeof scripts = async (tool, args) => {
        if (tool === 'fetch_evidence' && ++fetches === 2) {
          return { ok: false, error: 'media_evidence_removed' }
        }
        return scripts(tool, args)
      }

      await syntheticLeadTurn(call, leadInput([photo], 6), cwd, [])
      assert.strictEqual(proposals.length, 0)
      assert.deepEqual((await saved(cwd)).pending, [lotId])

      await syntheticLeadTurn(call, leadInput([photo], 6), cwd, [])

      assert.strictEqual(proposals.length, 1)
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('a /6 identity whose photo is removed before its estimate is stated again after Undo', async () => {
    await withCwd(async (cwd) => {
      // The photo is removed after the identity, so the estimate's re-read lists no observation.
      const removed: Reply = {
        exact: true,
        ok: true,
        batch: {
          revision: '4',
          lots: [{ id: lotId, observation_set_version: '1', observation_ids: [] }],
          observations: [],
        },
      }
      const { call, proposals } = scripted(
        [batchView('1'), removed, batchView('1'), batchView('1'), batchView('1')],
        [batchView(), batchView()],
      )

      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])
      assert.strictEqual(proposals.length, 1)
      assert.deepEqual((await saved(cwd)).pending, [lotId])

      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

      // The removal made the first identity stale, so it is stated again before the estimate.
      assert.strictEqual(proposals.length, 3)
      assert.strictEqual('quantity' in proposals[1], false)
      assert.strictEqual('quantity' in proposals[2], true)
    })
  })

  test('a retired lot whose photo was removed settles without waiting for Undo', async () => {
    await withCwd(async (cwd) => {
      const retired: Reply = {
        exact: true,
        ok: true,
        brief: {
          revision: '4',
          entries: [
            {
              kind: 'lot',
              lot_id: lotId,
              observation_set_version: '1',
              observation_ids: [],
              retired: true,
            },
          ],
          next_page_token: null,
        },
      }
      const { call, proposals } = scripted([retired])

      await syntheticLeadTurn(call, leadInput(), cwd, [])

      assert.strictEqual(proposals.length, 0)
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('a published reading removed when its lot is extended is cited again after Undo', async () => {
    await withCwd(async (cwd) => {
      const first = pinned('1', 'LED 0603 red ×5')
      const other = pinned('3', 'Resistor 10k')
      const labelled = { evidenceId: randomUUID(), versionId: randomUUID() }
      const otherLot = randomUUID()
      const [published, added, resistor] = [randomUUID(), randomUUID(), randomUUID()]
      const both = (version: string) =>
        page('5', [
          { kind: 'lot', lot_id: lotId, observation_set_version: version },
          { kind: 'lot', lot_id: otherLot, observation_set_version: '1' },
        ])
      // The first photo is removed once the labelled photo extends its lot.
      const removed = page('6', [
        {
          kind: 'lot',
          lot_id: lotId,
          observation_set_version: '2',
          observation_ids: [added],
        },
        { kind: 'lot', lot_id: otherLot, observation_set_version: '1' },
        { kind: 'observation', observation: { id: added, revision: '2' } },
        { kind: 'observation', observation: { id: resistor, revision: '2' } },
      ])
      const { call: scripts, proposals } = scripted(
        [both('1'), both('1'), removed, both('2'), both('2')],
        [EMPTY_BATCH],
        [],
        {
          recordReplies: [
            { ok: true, id: published, revision: '2' },
            { ok: true, id: resistor, revision: '2' },
            { ok: true, id: added, revision: '2' },
          ],
          lotReplies: [
            { ok: true, id: lotId, revision: '3' },
            { ok: true, id: otherLot, revision: '3' },
          ],
          notes: { [first.versionId]: first.note, [other.versionId]: other.note },
          labels: { [labelled.versionId]: 'Photo 3: LED 0603 red ×5' },
        },
      )
      let firstRemoved = false
      const call: typeof scripts = async (tool, args) =>
        firstRemoved && tool === 'fetch_evidence' && args.version_id === first.versionId
          ? { ok: false, error: 'media_evidence_removed' }
          : scripts(tool, args)
      await syntheticLeadTurn(call, leadInput([first, other]), cwd, [])
      assert.strictEqual(proposals.length, 2)

      firstRemoved = true
      await syntheticLeadTurn(call, leadInput([first, other]), cwd, [deliveredNotice(labelled)])
      assert.deepEqual(citedIn(proposals[2]), [added])
      assert.deepEqual((await saved(cwd)).pending, [lotId])

      // Undo restores the first photo.
      firstRemoved = false
      await syntheticLeadTurn(call, leadInput([first, other]), cwd, [])

      assert.strictEqual(proposals.length, 4)
      assert.deepEqual(citedIn(proposals[3]).sort(), [published, added].sort())
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('a removal a fallback check finds keeps a later lot from citing the photo', async () => {
    await withCwd(async (cwd) => {
      const labelled = pinned('1', '')
      const removed = pinned('2', 'Resistor 10k')
      const kept = pinned('3', 'Diode 1N4148')
      const [crystalLot, resistorLot, diodeLot] = [randomUUID(), randomUUID(), randomUUID()]
      const [, resistor] = [randomUUID(), randomUUID()]
      const lots = page(
        '5',
        [crystalLot, resistorLot, diodeLot].map((id) => ({
          kind: 'lot',
          lot_id: id,
          observation_set_version: '1',
        })),
      )
      const { call: scripts, proposals } = scripted([lots], [EMPTY_BATCH], [], {
        recordReplies: [undefined, { ok: true, id: resistor, revision: '2' }],
        lotReplies: [crystalLot, resistorLot, diodeLot].map((id) => ({
          ok: true,
          id,
          revision: '3',
        })),
        notes: { [removed.versionId]: removed.note, [kept.versionId]: kept.note },
        labels: { [labelled.versionId]: 'Photo 1: Crystal 16 MHz' },
      })
      // The resistor's photo is removed after it is read: later fetches are refused, and the
      // server refuses an identity that cites it.
      let resistorFetches = 0
      const call: typeof scripts = async (tool, args) => {
        if (tool === 'fetch_evidence' && args.version_id === removed.versionId) {
          if (++resistorFetches > 1) {
            return { ok: false, error: 'media_evidence_removed' }
          }
        }
        if (
          tool === 'propose' &&
          citedIn(args.proposal as Record<string, unknown>).includes(resistor)
        ) {
          return { ok: false, error: 'media_evidence_removed' }
        }
        return scripts(tool, args)
      }

      await syntheticLeadTurn(call, leadInput([labelled, removed, kept]), cwd, [])

      assert.deepEqual(
        proposals.map((proposal) => proposal.subject_id),
        [crystalLot, diodeLot],
      )
      assert.deepEqual((await saved(cwd)).pending, [resistorLot])
    })
  })

  test('a /6 lot waiting for Undo does not fetch notes for an identity already stated', async () => {
    await withCwd(async (cwd) => {
      const [first, second] = [pinned('1', 'LED 0603 red'), pinned('2', 'LED 0603 red')]
      const [kept, hidden] = [randomUUID(), randomUUID()]
      // The second photo was removed before publication, and stays removed.
      const partial: Reply = {
        exact: true,
        ok: true,
        batch: {
          revision: '4',
          lots: [{ id: lotId, observation_set_version: '1', observation_ids: [kept] }],
          observations: [{ id: kept, operator_edited: false }],
        },
      }
      const { call: scripts, proposals } = scripted(
        [partial, partial, partial],
        [batchView()],
        [],
        {
          recordReplies: [
            { ok: true, id: kept, revision: '2' },
            { ok: true, id: hidden, revision: '2' },
          ],
          notes: { [first.versionId]: first.note, [second.versionId]: second.note },
        },
      )
      let fetchFails = false
      const call: typeof scripts = async (tool, args) =>
        fetchFails && tool === 'fetch_evidence' ? TOOL_FAILED : scripts(tool, args)
      await syntheticLeadTurn(call, leadInput([first, second], 6), cwd, [])
      assert.strictEqual(proposals.length, 1)

      fetchFails = true
      await syntheticLeadTurn(call, leadInput([first, second], 6), cwd, [])

      assert.strictEqual(proposals.length, 1)
      assert.deepEqual((await saved(cwd)).pending, [lotId])
    })
  })

  test('a /6 identity whose photo a retried note check finds removed is stated again after Undo', async () => {
    await withCwd(async (cwd) => {
      const { call: scripts, proposals } = scripted(
        [
          batchView('1'),
          batchView('1'),
          batchView('1'),
          batchView('1'),
          batchView('1'),
          batchView('1'),
          batchView('1'),
        ],
        [batchView(), batchView()],
        [{ ok: true }, TOOL_FAILED],
      )
      // On the retry the read still lists the photo, but its note check finds it removed.
      let removed = false
      const call: typeof scripts = async (tool, args) =>
        removed && tool === 'fetch_evidence'
          ? { ok: false, error: 'media_evidence_removed' }
          : scripts(tool, args)
      await expect(syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])).rejects.toThrow(
        /synthetic_estimate_refused/,
      )

      removed = true
      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])
      assert.strictEqual(proposals.length, 1)

      // Undo restores the photo; the removal made the identity stale, so it is stated again.
      removed = false
      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

      assert.strictEqual(proposals.length, 3)
      assert.strictEqual('quantity' in proposals[1], false)
      assert.strictEqual('quantity' in proposals[2], true)
    })
  })

  test('a /6 photo found removed on its second reading leaves its first uncited', async () => {
    await withCwd(async (cwd) => {
      const photo: Photo = { ...PHOTO, note: 'LED 0603 red; LED 0603 red' }
      const { call: scripts, proposals } = scripted([batchView('1')], [batchView()], [], {
        notes: { [photo.versionId]: photo.note },
      })
      // The first note check succeeds; the photo is removed before the second. The server refuses
      // an identity that cites it.
      let fetches = 0
      let removed = false
      const call: typeof scripts = async (tool, args) => {
        if (tool === 'fetch_evidence' && ++fetches === 3) {
          removed = true
        }
        if (removed && (tool === 'fetch_evidence' || tool === 'propose')) {
          return { ok: false, error: 'media_evidence_removed' }
        }
        return scripts(tool, args)
      }

      await syntheticLeadTurn(call, leadInput([photo], 6), cwd, [])

      assert.strictEqual(proposals.length, 0)
      assert.deepEqual((await saved(cwd)).pending, [lotId])
    })
  })

  test('a /7 member the brief withholds is left uncited without waiting for Undo', async () => {
    await withCwd(async (cwd) => {
      const reading = randomUUID()
      // The lot still lists the observation, but the brief withholds its entry.
      const withheld: Reply = {
        exact: true,
        ok: true,
        brief: {
          revision: '4',
          entries: [
            {
              kind: 'lot',
              lot_id: lotId,
              observation_set_version: '1',
              observation_ids: [reading],
            },
          ],
          next_page_token: null,
        },
      }
      const { call, proposals } = scripted([withheld], [EMPTY_BATCH], [], {
        recordReplies: [{ ok: true, id: reading, revision: '2' }],
      })

      await syntheticLeadTurn(call, leadInput(), cwd, [])

      assert.strictEqual(proposals.length, 0)
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('a /7 reading only suggested for its lot is not kept waiting for Undo', async () => {
    await withCwd(async (cwd) => {
      const reading = randomUUID()
      const suggested: Reply = {
        exact: true,
        ok: true,
        brief: {
          revision: '4',
          entries: [
            {
              kind: 'lot',
              lot_id: lotId,
              observation_set_version: '1',
              observation_ids: [],
              suggested_observation_ids: [reading],
            },
          ],
          next_page_token: null,
        },
      }
      const { call, proposals } = scripted([suggested], [EMPTY_BATCH], [], {
        recordReplies: [{ ok: true, id: reading, revision: '2' }],
      })

      await syntheticLeadTurn(call, leadInput(), cwd, [])

      assert.strictEqual(proposals.length, 0)
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('a label-only lot whose only fallback note is removed waits, and publishes after Undo', async () => {
    await withCwd(async (cwd) => {
      const labelled = pinned('1', '')
      const sealed = pinned('2', 'Resistor 10k')
      const otherLot = randomUUID()
      const [crystal, resistor] = [randomUUID(), randomUUID()]
      // The sealed photo is removed after it is read: the brief lists neither its note nor its
      // observation.
      const removedView: Reply = {
        exact: true,
        ok: true,
        brief: {
          revision: '4',
          entries: [
            {
              kind: 'lot',
              lot_id: lotId,
              observation_set_version: '1',
              observation_ids: [crystal],
            },
            { kind: 'lot', lot_id: otherLot, observation_set_version: '1', observation_ids: [] },
            { kind: 'observation', observation: { id: crystal, revision: '2' } },
          ],
          next_page_token: null,
        },
      }
      const both = page('5', [
        { kind: 'lot', lot_id: lotId, observation_set_version: '1' },
        { kind: 'lot', lot_id: otherLot, observation_set_version: '1' },
      ])
      const { call: scripts, proposals } = scripted([removedView, both, both], [EMPTY_BATCH], [], {
        recordReplies: [
          { ok: true, id: crystal, revision: '2' },
          { ok: true, id: resistor, revision: '2' },
        ],
        lotReplies: [
          { ok: true, id: lotId, revision: '3' },
          { ok: true, id: otherLot, revision: '3' },
        ],
        notes: { [sealed.versionId]: sealed.note },
        labels: { [labelled.versionId]: 'Photo 1: Crystal 16 MHz' },
      })
      let removed = false
      const call: typeof scripts = async (tool, args) =>
        removed && tool === 'fetch_evidence' && args.version_id === sealed.versionId
          ? { ok: false, error: 'media_evidence_removed' }
          : scripts(tool, args)
      // The sealed photo is removed once both lots have formed.
      let formed = 0
      const examine: typeof scripts = async (tool, args) => {
        const reply = await call(tool, args)
        if (tool === 'propose_lot' && ++formed === 2) {
          removed = true
        }
        return reply
      }

      await syntheticLeadTurn(examine, leadInput([labelled, sealed]), cwd, [])
      assert.strictEqual(proposals.length, 0)
      assert.deepEqual((await saved(cwd)).pending.sort(), [lotId, otherLot].sort())

      removed = false
      await syntheticLeadTurn(call, leadInput([labelled, sealed]), cwd, [])

      const identity = proposals.find((proposal) => proposal.subject_id === lotId)!
      assert.deepEqual(citedIn(identity), [crystal])
      const notes = (identity.sources as { note_id: string }[]).map((source) => source.note_id)
      assert.deepEqual(notes, [noteIdOf(sealed)])
    })
  })

  test('a settled lot whose photo is removed and restored states its identity again', async () => {
    await withCwd(async (cwd) => {
      const identityId = randomUUID()
      const removedView: Reply = {
        exact: true,
        ok: true,
        brief: {
          revision: '4',
          entries: [
            { kind: 'lot', lot_id: lotId, observation_set_version: '1', observation_ids: [] },
          ],
          next_page_token: null,
        },
      }
      const { call: scripts, proposals } = scripted(
        [LOT_PAGE, EMPTY_BATCH, removedView, LOT_PAGE, LOT_PAGE],
        [EMPTY_BATCH],
        [{ ok: true, id: identityId }],
      )
      let removed = false
      const call = removing(scripts, PHOTO.versionId, () => removed)
      await syntheticLeadTurn(call, leadInput(), cwd, [])
      assert.deepEqual((await saved(cwd)).pending, [])

      // Review removes the photo: the lead is told, and its identity is stale.
      const removal = {
        id: randomUUID(),
        seq: '2',
        kind: 'revision',
        payload: {
          schema_version: 'bench-intake-revision/2',
          fields: ['identity'],
          reason: 'The operator deleted evidence from this batch.',
          changes: [
            { kind: 'evidence', evidence_id: PHOTO.evidenceId, removed: true },
            {
              kind: 'proposal',
              proposal_id: identityId,
              proposal_kind: 'examine-identity/2',
              state: 'stale',
              reason: 'evidence_removed',
            },
          ],
        },
      }
      removed = true
      await syntheticLeadTurn(call, leadInput(), cwd, [removal])
      assert.strictEqual(proposals.length, 1)
      assert.deepEqual((await saved(cwd)).pending, [lotId])
      removed = false

      // Undo restores it.
      await syntheticLeadTurn(call, leadInput(), cwd, [])

      assert.strictEqual(proposals.length, 2)
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  const removalNotice = (evidenceId: string, staleIds: string[]) => ({
    id: randomUUID(),
    seq: '2',
    kind: 'revision',
    payload: {
      schema_version: 'bench-intake-revision/2',
      fields: ['identity'],
      reason: 'The operator deleted evidence from this batch.',
      changes: [
        { kind: 'evidence', evidence_id: evidenceId, removed: true },
        ...staleIds.map((proposalId) => ({
          kind: 'proposal',
          proposal_id: proposalId,
          proposal_kind: 'examine-identity/2',
          state: 'stale',
          reason: 'evidence_removed',
        })),
      ],
    },
  })

  test('a published label-only lot whose fallback note is removed waits, and states it after Undo', async () => {
    await withCwd(async (cwd) => {
      const labelled = pinned('1', '')
      const sealed = pinned('2', 'Resistor 10k')
      const otherLot = randomUUID()
      const crystal = randomUUID()
      const both = page('5', [
        { kind: 'lot', lot_id: lotId, observation_set_version: '1' },
        { kind: 'lot', lot_id: otherLot, observation_set_version: '1' },
      ])
      // With the sealed photo removed, the brief lists neither its note nor its observation.
      const removedView: Reply = {
        exact: true,
        ok: true,
        brief: {
          revision: '6',
          entries: [
            {
              kind: 'lot',
              lot_id: lotId,
              observation_set_version: '1',
              observation_ids: [crystal],
            },
            { kind: 'lot', lot_id: otherLot, observation_set_version: '1', observation_ids: [] },
            { kind: 'observation', observation: { id: crystal, revision: '2' } },
          ],
          next_page_token: null,
        },
      }
      const {
        call: scripts,
        proposals,
        server,
      } = scripted([], [EMPTY_BATCH], [], {
        recordReplies: [{ ok: true, id: crystal, revision: '2' }],
        lotReplies: [
          { ok: true, id: lotId, revision: '3' },
          { ok: true, id: otherLot, revision: '3' },
        ],
        notes: { [sealed.versionId]: sealed.note },
        labels: { [labelled.versionId]: 'Photo 1: Crystal 16 MHz' },
      })
      let removed = false
      const ids = new Map<string, string>()
      const call = identified(
        viewing(
          async (tool, args) =>
            removed && tool === 'fetch_evidence' && args.version_id === sealed.versionId
              ? { ok: false, error: 'media_evidence_removed' }
              : scripts(tool, args),
          server,
          () => (removed ? removedView : both),
        ),
        ids,
      )
      await syntheticLeadTurn(call, leadInput([labelled, sealed]), cwd, [])
      const stated = proposals.filter((proposal) => proposal.subject_id === lotId).length
      assert.strictEqual(stated, 1)

      removed = true
      await syntheticLeadTurn(call, leadInput([labelled, sealed]), cwd, [
        removalNotice(sealed.evidenceId, [ids.get(lotId)!, ids.get(otherLot)!]),
      ])
      assert.strictEqual(
        proposals.filter((proposal) => proposal.subject_id === lotId).length,
        stated,
      )
      assert.ok((await saved(cwd)).pending.includes(lotId))

      removed = false
      await syntheticLeadTurn(call, leadInput([labelled, sealed]), cwd, [])

      assert.strictEqual(
        proposals.filter((proposal) => proposal.subject_id === lotId).length,
        stated + 1,
      )
    })
  })

  test('a stale notice about an identity since replaced states nothing again', async () => {
    await withCwd(async (cwd) => {
      const later = { evidenceId: randomUUID(), versionId: randomUUID() }
      let version = '1'
      const {
        call: scripts,
        proposals,
        server,
      } = scripted([], [EMPTY_BATCH], [], {
        labels: { [later.versionId]: 'Photo 2: LED 0603 red ×7' },
      })
      const ids = new Map<string, string>()
      const call = identified(
        viewing(scripts, server, () =>
          page('5', [{ kind: 'lot', lot_id: lotId, observation_set_version: version }]),
        ),
        ids,
      )
      await syntheticLeadTurn(call, leadInput(), cwd, [])
      const replaced = ids.get(lotId)!
      version = '2'
      await syntheticLeadTurn(call, leadInput(), cwd, [deliveredNotice(later)])
      assert.strictEqual(proposals.length, 2)

      // The notice about the first identity arrives again, after the second replaced it.
      const notice = removalNotice(randomUUID(), [replaced])
      await syntheticLeadTurn(call, leadInput(), cwd, [notice])

      assert.strictEqual(proposals.length, 2)
    })
  })

  test('a settled /6 lot whose photo is removed waits on the revision notice, and states it after Undo', async () => {
    await withCwd(async (cwd) => {
      let removed = false
      const { call: scripts, proposals, server } = scripted([], [batchView(), batchView()])
      const removedView: Reply = {
        ok: true,
        batch: {
          revision: '6',
          lots: [{ id: lotId, observation_set_version: '1', observation_ids: [] }],
          observations: [],
        },
      }
      const call = viewing(scripts, server, () => (removed ? removedView : batchView('1')))
      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])
      const stated = proposals.length
      assert.deepEqual((await saved(cwd)).pending, [])

      // A `/6` notice names no change.
      removed = true
      const notice = {
        id: randomUUID(),
        seq: '2',
        kind: 'revision',
        payload: { fields: ['identity'], reason: 'The operator deleted evidence from this batch.' },
      }
      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [notice])
      assert.strictEqual(proposals.length, stated)
      assert.deepEqual((await saved(cwd)).pending, [lotId])

      removed = false
      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

      // The identity and the estimate the removal made stale are both sent again.
      const restated = proposals.slice(stated)
      assert.strictEqual(restated.length, 2)
      assert.deepEqual(restated[1].quantity, { value: '5', status: 'estimated' })
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('a /7 reading moved to another lot and withheld is not kept waiting for Undo', async () => {
    await withCwd(async (cwd) => {
      const reading = randomUUID()
      const moved: Reply = {
        exact: true,
        ok: true,
        brief: {
          revision: '4',
          entries: [
            { kind: 'lot', lot_id: lotId, observation_set_version: '2', observation_ids: [] },
            {
              kind: 'lot',
              lot_id: randomUUID(),
              observation_set_version: '1',
              observation_ids: [reading],
            },
          ],
          next_page_token: null,
        },
      }
      const { call, proposals } = scripted([moved], [EMPTY_BATCH], [], {
        recordReplies: [{ ok: true, id: reading, revision: '2' }],
      })

      await syntheticLeadTurn(call, leadInput(), cwd, [])

      assert.strictEqual(proposals.length, 0)
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('a write refused for a removal is planned again from the readings as they are now', async () => {
    await withCwd(async (cwd) => {
      const second: Photo = {
        evidenceId: randomUUID(),
        versionId: randomUUID(),
        note: 'LED 0603 red',
      }
      const [kept, removed] = [randomUUID(), randomUUID()]
      // Review removes the second photo and corrects the kept reading before the replan reads.
      const survived = page('5', [
        { kind: 'lot', lot_id: lotId, observation_set_version: '2', observation_ids: [kept] },
        { kind: 'observation', observation: { id: kept, revision: '3' } },
      ])
      const {
        call: scripts,
        proposals,
        server,
      } = scripted([], [EMPTY_BATCH], [{ ok: false, error: 'media_evidence_removed' }], {
        recordReplies: [
          { ok: true, id: kept, revision: '2' },
          { ok: true, id: removed, revision: '2' },
        ],
        notes: { [second.versionId]: second.note },
      })
      let removedYet = false
      const call = viewing(
        async (tool, args) => {
          const reply = await scripts(tool, args)
          removedYet ||= reply.error === 'media_evidence_removed'
          return reply
        },
        server,
        () => (removedYet ? survived : LOT_PAGE),
      )

      await syntheticLeadTurn(call, leadInput([PHOTO, second]), cwd, [])

      // The corrected reading is the operator's now, so nothing is left to cite.
      assert.strictEqual(proposals.length, 0)
    })
  })

  test('a /7 reading in no lot whose photo is still there is not kept waiting for Undo', async () => {
    await withCwd(async (cwd) => {
      const reading = randomUUID()
      // Review moved the reading out of every lot, and the brief withholds it for its text.
      const withheld: Reply = {
        exact: true,
        ok: true,
        brief: {
          revision: '4',
          entries: [
            { kind: 'lot', lot_id: lotId, observation_set_version: '2', observation_ids: [] },
          ],
          next_page_token: null,
        },
      }
      const { call, proposals } = scripted([withheld], [EMPTY_BATCH], [], {
        recordReplies: [{ ok: true, id: reading, revision: '2' }],
      })

      await syntheticLeadTurn(call, leadInput(), cwd, [])

      assert.strictEqual(proposals.length, 0)
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })
})
