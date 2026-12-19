import { useSystemClock } from '#test/support/clocks.ts'
// The synthetic lead's counts and /6 estimates when the operator edits a reading or note.
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { syntheticLeadTurn } from './synthetic-lead.ts'
import {
  EMPTY_BATCH,
  LOT_PAGE,
  PHOTO,
  type Photo,
  type Reply,
  STALE,
  TOOL_FAILED,
  batchView,
  deliveredNotice,
  leadInput,
  lotId,
  page,
  pinned,
  saved,
  scripted,
  viewing,
  withCwd,
} from '#test/support/synthetic-lead-world.ts'

useSystemClock()

describe('synthetic-lead.counts', () => {
  test('a /6 lot retried after the operator edited its counted observation is given no count', async () => {
    await withCwd(async (cwd) => {
      const counted = randomUUID()
      const edited: Reply = {
        ok: true,
        batch: { revision: '6', lots: [], observations: [{ id: counted, operator_edited: true }] },
      }
      const { call, lotCalls } = scripted(
        [edited, batchView('1'), batchView('1')],
        [batchView(), batchView()],
        [],
        {
          recordReplies: [{ ok: true, id: counted, revision: '2' }],
          lotReplies: [STALE],
        },
      )

      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

      assert.strictEqual(lotCalls[0].estimated_quantity, '5')
      assert.strictEqual(lotCalls[1].estimated_quantity, undefined)
    })
  })

  test('a /6 replacement attempt that opens after the operator edited the count gives none', async () => {
    await withCwd(async (cwd) => {
      const counted = randomUUID()
      const edited: Reply = {
        ok: true,
        batch: { revision: '6', lots: [], observations: [{ id: counted, operator_edited: true }] },
      }
      const { call, lotCalls } = scripted(
        [edited, edited, batchView('1'), batchView('1')],
        [batchView(), batchView()],
        [],
        {
          recordReplies: [{ ok: true, id: counted, revision: '2' }],
          lotReplies: [TOOL_FAILED],
        },
      )
      await expect(syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])).rejects.toThrow(
        /synthetic_examination_incomplete/,
      )

      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

      assert.strictEqual(lotCalls[1].estimated_quantity, undefined)
    })
  })

  test('a /6 estimate left pending is not published once the operator corrected its count', async () => {
    await withCwd(async (cwd) => {
      const counted = randomUUID()
      const corrected: Reply = {
        ok: true,
        batch: {
          revision: '6',
          lots: [{ id: lotId, observation_set_version: '1' }],
          observations: [{ id: counted, operator_edited: true }],
        },
      }
      const { call, proposals } = scripted(
        [batchView('1'), batchView('1'), corrected, corrected],
        [batchView(), batchView()],
        [{ ok: true }, TOOL_FAILED],
        { recordReplies: [{ ok: true, id: counted, revision: '2' }] },
      )
      await expect(syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])).rejects.toThrow(
        /synthetic_estimate_refused/,
      )

      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

      assert.strictEqual(proposals.length, 1)
      assert.strictEqual('quantity' in proposals[0], false)
      // The lot settles; the identity it stated is kept, so a later call that changes nothing
      // states nothing.
      const checkpoint = await saved(cwd)
      assert.deepEqual(checkpoint.pending, [])
      assert.strictEqual(checkpoint.identityPublished.length, 1)
    })
  })

  test('a /6 count corrected between two recordings is not given to the new lot', async () => {
    await withCwd(async (cwd) => {
      const first = pinned('0', PHOTO.note)
      const second = pinned('f', 'LED 0603 red')
      const [counted, plain] = [randomUUID(), randomUUID()]
      // The operator corrected the first count after the second recording.
      const corrected: Reply = {
        ok: true,
        batch: {
          revision: '6',
          lots: [],
          observations: [{ id: counted, operator_edited: true }, { id: plain }],
        },
      }
      const { call, lotCalls } = scripted(
        [batchView('1'), batchView('1')],
        [batchView(), corrected],
        [],
        {
          recordReplies: [
            { ok: true, id: counted, revision: '2' },
            { ok: true, id: plain, revision: '4' },
          ],
          notes: { [first.versionId]: first.note, [second.versionId]: second.note },
        },
      )

      await syntheticLeadTurn(call, leadInput([first, second], 6), cwd, [])

      assert.strictEqual(lotCalls[0].estimated_quantity, undefined)
      assert.strictEqual(lotCalls[0].base_revision, '6')
    })
  })

  test('a /6 count read under a note corrected since is not given to the lot', async () => {
    await withCwd(async (cwd) => {
      const { call, lotCalls } = scripted(
        [batchView(), batchView(), batchView(), batchView('1')],
        [batchView(), batchView()],
        [],
        { lotReplies: [STALE, STALE, STALE] },
      )
      await expect(syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])).rejects.toThrow(
        /synthetic_examination_incomplete/,
      )

      // The replacement attempt seals the corrected note.
      await syntheticLeadTurn(call, leadInput([{ ...PHOTO, note: 'LED 0603 red ×9' }], 6), cwd, [])

      assert.strictEqual(lotCalls.length, 4)
      assert.strictEqual(lotCalls[3].estimated_quantity, undefined)
    })
  })

  test('a /6 count whose note is corrected before its lot is proposed is not given', async () => {
    await withCwd(async (cwd) => {
      const notes: Record<string, string> = {}
      const {
        call: scripts,
        lotCalls,
        proposals,
      } = scripted([batchView('1')], [batchView(), batchView()], [], {
        notes,
      })
      // Review corrects the note once the observation is recorded.
      const call: typeof scripts = async (tool, args) => {
        const reply = await scripts(tool, args)
        if (tool === 'record_observation') {
          notes[PHOTO.versionId] = 'LED 0603 red ×9'
        }
        return reply
      }

      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

      assert.strictEqual(lotCalls.length, 1)
      assert.strictEqual(lotCalls[0].estimated_quantity, undefined)
      assert.strictEqual(proposals.length, 0)
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('a /6 count is checked again after a stale reply, when its note may have changed', async () => {
    await withCwd(async (cwd) => {
      const notes: Record<string, string> = {}
      const {
        call: scripts,
        lotCalls,
        proposals,
      } = scripted([batchView(), batchView('1')], [batchView(), batchView()], [], {
        lotReplies: [STALE],
        notes,
      })
      // Review corrects the note while the first proposal is refused as stale.
      const call: typeof scripts = async (tool, args) => {
        const reply = await scripts(tool, args)
        if (tool === 'propose_lot') {
          notes[PHOTO.versionId] = 'LED 0603 red ×9'
        }
        return reply
      }

      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

      assert.strictEqual(lotCalls[0].estimated_quantity, '5')
      assert.strictEqual(lotCalls[1].estimated_quantity, undefined)
      assert.strictEqual(proposals.length, 0)
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test("a /6 count read from an unannotated photo's label is given and published", async () => {
    await withCwd(async (cwd) => {
      const second: Photo = { evidenceId: randomUUID(), versionId: randomUUID(), note: '' }
      const crystalLot = randomUUID()
      const both: Reply = {
        ok: true,
        batch: {
          revision: '5',
          lots: [
            { id: lotId, observation_set_version: '1' },
            { id: crystalLot, observation_set_version: '1' },
          ],
        },
      }
      const { call, lotCalls, proposals } = scripted(
        [batchView(), both, both, both, both],
        [batchView(), batchView()],
        [],
        {
          lotReplies: [
            { ok: true, id: lotId, revision: '3' },
            { ok: true, id: crystalLot, revision: '3' },
          ],
          labels: { [second.versionId]: 'Photo 2: Crystal 16 MHz ×3' },
        },
      )

      await syntheticLeadTurn(call, leadInput([PHOTO, second], 6), cwd, [])

      const crystal = lotCalls.find((lot) => String(lot.label).includes('crystal'))
      assert.strictEqual(crystal?.estimated_quantity, '3')
      assert.strictEqual(proposals.length, 4)
    })
  })

  test('a /6 estimate is not sent when the note is corrected after the identity', async () => {
    await withCwd(async (cwd) => {
      const notes: Record<string, string> = {}
      const { call: scripts, proposals } = scripted(
        [batchView('1'), batchView('1')],
        [batchView(), batchView()],
        [],
        {
          notes,
        },
      )
      // Review corrects the note as the identity is accepted.
      const call: typeof scripts = async (tool, args) => {
        const reply = await scripts(tool, args)
        if (tool === 'propose') {
          notes[PHOTO.versionId] = 'LED 0603 red ×9'
        }
        return reply
      }

      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

      assert.strictEqual(proposals.length, 1)
      assert.strictEqual('quantity' in proposals[0], false)
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('a /6 estimate is not sent once the operator edits its observation after the identity', async () => {
    await withCwd(async (cwd) => {
      const counted = randomUUID()
      const edited: Reply = {
        ok: true,
        batch: {
          revision: '6',
          lots: [{ id: lotId, observation_set_version: '1', observation_ids: [counted] }],
          observations: [{ id: counted, operator_edited: true }],
        },
      }
      const { call, proposals } = scripted(
        [batchView('1'), edited],
        [batchView(), batchView()],
        [],
        {
          recordReplies: [{ ok: true, id: counted, revision: '2' }],
        },
      )

      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

      assert.strictEqual(proposals.length, 1)
      assert.strictEqual('quantity' in proposals[0], false)
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('a /6 lot whose older readings change one at a time still publishes its new count', async () => {
    await withCwd(async (cwd) => {
      const older = ['1', '2', '3'].map((digit) => pinned(digit, ''))
      const sealed = pinned('9', 'Resistor 10k')
      const added = { evidenceId: randomUUID(), versionId: randomUUID() }
      const otherLot = randomUUID()
      const view = (version: string): Reply => ({
        ok: true,
        batch: {
          revision: '3',
          lots: [
            { id: lotId, observation_set_version: version },
            { id: otherLot, observation_set_version: '1' },
          ],
        },
      })
      const labels: Record<string, string> = Object.fromEntries(
        older.map((photo, index) => [photo.versionId, `Photo ${index + 1}: LED 0603 red`]),
      )
      labels[added.versionId] = 'Photo 5: LED 0603 red ×5'
      const { call: scripts, proposals } = scripted(
        [view('1'), ...Array.from({ length: 7 }, () => view('2'))],
        [batchView()],
        [],
        {
          lotReplies: [
            { ok: true, id: lotId, revision: '3' },
            { ok: true, id: otherLot, revision: '3' },
          ],
          notes: { [sealed.versionId]: sealed.note },
          labels,
        },
      )
      // On the second turn, each identity is followed by Review correcting one older label.
      let changing = false
      let changed = 0
      const call: typeof scripts = async (tool, args) => {
        const reply = await scripts(tool, args)
        const proposal = args.proposal as Record<string, unknown> | undefined
        if (changing && tool === 'propose' && proposal?.subject_id === lotId && changed < 3) {
          labels[older[changed].versionId] = `Photo ${changed + 1}: LED 0805 green`
          changed += 1
        }
        return reply
      }
      await syntheticLeadTurn(call, leadInput([...older, sealed], 6), cwd, [])

      changing = true
      await syntheticLeadTurn(call, leadInput([...older, sealed], 6), cwd, [deliveredNotice(added)])

      const estimate = proposals.at(-1)!
      assert.deepEqual(estimate.quantity, { value: '5', status: 'estimated' })
    })
  })

  test('a /7 identity extended by a newer count states that count, and keeps it after', async () => {
    await withCwd(async (cwd) => {
      const later = { evidenceId: randomUUID(), versionId: randomUUID() }
      const last = { evidenceId: randomUUID(), versionId: randomUUID() }
      const set = (version: string) =>
        page('5', [{ kind: 'lot', lot_id: lotId, observation_set_version: version }])
      const { call, proposals, facts } = scripted(
        [LOT_PAGE, LOT_PAGE, set('2'), set('2'), set('3')],
        [EMPTY_BATCH],
        [],
        {
          labels: {
            [later.versionId]: 'Photo 2: LED 0603 red ×7',
            [last.versionId]: 'Photo 3: LED 0603 red',
          },
        },
      )
      const counted = (index: number) => (facts[index].quantity as { value: string }).value
      await syntheticLeadTurn(call, leadInput(), cwd, [])
      assert.strictEqual(counted(0), '5')

      await syntheticLeadTurn(call, leadInput(), cwd, [deliveredNotice(later)])
      assert.strictEqual(counted(1), '7')

      // A photo with no count replaces the identity, and the facts keep the count last stated.
      await syntheticLeadTurn(call, leadInput(), cwd, [deliveredNotice(last)])

      assert.strictEqual(proposals.length, 3)
      assert.strictEqual(facts.length, 3)
      assert.strictEqual(counted(2), '7')
    })
  })

  test('a /6 lot extended without a count states its identity but no estimate again', async () => {
    await withCwd(async (cwd) => {
      const later = { evidenceId: randomUUID(), versionId: randomUUID() }
      const { call, proposals } = scripted(
        [batchView('1'), batchView('1'), batchView('2'), batchView('2')],
        [batchView(), batchView()],
        [],
        { labels: { [later.versionId]: 'Photo 2: LED 0603 red' } },
      )
      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])
      assert.strictEqual(proposals.length, 2)

      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [deliveredNotice(later)])

      assert.strictEqual(proposals.length, 3)
      assert.strictEqual('quantity' in proposals[2], false)
    })
  })

  test('a new reading counted zero keeps the count a /7 identity last stated', async () => {
    await withCwd(async (cwd) => {
      const later = { evidenceId: randomUUID(), versionId: randomUUID() }
      const extended = page('5', [{ kind: 'lot', lot_id: lotId, observation_set_version: '2' }])
      const { call, proposals, facts } = scripted(
        [LOT_PAGE, LOT_PAGE, extended],
        [EMPTY_BATCH],
        [],
        { labels: { [later.versionId]: 'Photo 2: LED 0603 red ×0' } },
      )
      await syntheticLeadTurn(call, leadInput(), cwd, [])

      await syntheticLeadTurn(call, leadInput(), cwd, [deliveredNotice(later)])

      assert.strictEqual(proposals.length, 2)
      assert.strictEqual((facts[1].quantity as { value: string }).value, '5')
    })
  })

  test('a /7 identity accepted by a turn that then stopped takes the newer count next', async () => {
    await withCwd(async (cwd) => {
      const later = { evidenceId: randomUUID(), versionId: randomUUID() }
      let version = '1'
      const {
        call: scripts,
        proposals,
        facts,
        server,
      } = scripted([], [EMPTY_BATCH], [], {
        labels: { [later.versionId]: 'Photo 2: LED 0603 red ×7' },
      })
      let stopped = false
      const call = viewing(
        async (tool, args) => {
          const reply = await scripts(tool, args)
          if (tool === 'propose' && !stopped) {
            stopped = true
            throw new Error('stopped')
          }
          return reply
        },
        server,
        () => page('5', [{ kind: 'lot', lot_id: lotId, observation_set_version: version }]),
      )
      // The turn stops once the identity is accepted, before its facts.
      await expect(syntheticLeadTurn(call, leadInput(), cwd, [])).rejects.toThrow(/stopped/)
      assert.strictEqual(proposals.length, 1)
      assert.strictEqual(facts.length, 0)

      version = '2'
      await syntheticLeadTurn(call, leadInput(), cwd, [deliveredNotice(later)])

      assert.strictEqual((facts.at(-1)!.quantity as { value: string }).value, '7')
    })
  })

  test('a /6 lot read with a count the contract refuses is proposed without one', async () => {
    await withCwd(async (cwd) => {
      const counted = pinned('3', 'Quartz 16 MHz ×0; Diode 1N4148 ×007')
      const diodeLot = randomUUID()
      const {
        call: scripts,
        lotCalls,
        server,
      } = scripted([], [batchView(), batchView()], [], {
        notes: { [counted.versionId]: counted.note },
        lotReplies: [
          { ok: true, id: lotId, revision: '3' },
          { ok: true, id: diodeLot, revision: '3' },
        ],
      })
      const call = viewing(scripts, server, () => ({
        ok: true,
        batch: {
          revision: '3',
          lots: [
            { id: lotId, observation_set_version: '1' },
            { id: diodeLot, observation_set_version: '1' },
          ],
        },
      }))

      await syntheticLeadTurn(call, leadInput([counted], 6), cwd, [])

      assert.strictEqual(lotCalls.length, 2)
      assert.ok(lotCalls.every((args) => !('estimated_quantity' in args)))
    })
  })

  test('a /6 estimate left pending is not replaced by an older count once its reading is corrected', async () => {
    await withCwd(async (cwd) => {
      const fewer = pinned('4', 'LED 0603 red ×5')
      const later = { evidenceId: randomUUID(), versionId: randomUUID() }
      let laterReading = ''
      let stage: 'first' | 'extended' | 'corrected' = 'first'
      const {
        call: scripts,
        proposals,
        server,
      } = scripted([], [batchView(), batchView()], [], {
        notes: { [fewer.versionId]: fewer.note },
        labels: { [later.versionId]: 'Photo 9: LED 0603 red ×10' },
      })
      const call = viewing(
        async (tool, args) => {
          const proposal = args.proposal as { quantity?: { value: string } } | undefined
          if (stage === 'extended' && tool === 'propose' && proposal?.quantity?.value === '10') {
            return TOOL_FAILED
          }
          const reply = await scripts(tool, args)
          if (tool === 'record_observation' && args.evidence_version_id === later.versionId) {
            laterReading = String(reply.id)
          }
          return reply
        },
        server,
        () => {
          if (stage !== 'corrected') {
            return batchView(stage === 'first' ? '1' : '2')
          }
          // Review corrects the later reading's count.
          const ids = [...server.observations.keys()]
          return {
            ok: true,
            batch: {
              revision: '6',
              lots: [{ id: lotId, observation_set_version: '3', observation_ids: ids }],
              observations: ids.map((id) => ({ id, operator_edited: id === laterReading })),
            },
          }
        },
      )
      const quantities = () =>
        proposals.flatMap((proposal) =>
          'quantity' in proposal ? [(proposal.quantity as { value: string }).value] : [],
        )
      await syntheticLeadTurn(call, leadInput([fewer], 6), cwd, [])
      assert.deepEqual(quantities(), ['5'])

      stage = 'extended'
      await expect(
        syntheticLeadTurn(call, leadInput([fewer], 6), cwd, [deliveredNotice(later)]),
      ).rejects.toThrow(/synthetic_estimate_refused/)

      stage = 'corrected'
      await syntheticLeadTurn(call, leadInput([fewer], 6), cwd, [])

      assert.deepEqual(quantities(), ['5'])
    })
  })
})
