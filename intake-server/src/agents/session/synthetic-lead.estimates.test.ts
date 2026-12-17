import { useSystemClock } from '#test/support/clocks.ts'
// The synthetic lead's /6 estimates around a removed photo and its Undo.
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { syntheticLeadTurn } from '#/agents/session/synthetic-lead.ts'
import {
  PHOTO,
  type Photo,
  type Reply,
  TOOL_FAILED,
  batchView,
  deliveredNotice,
  leadInput,
  legacyNotice,
  lotId,
  pinned,
  removing,
  saved,
  scripted,
  viewing,
  withCwd,
} from '#test/support/synthetic-lead-world.ts'

useSystemClock()

describe('synthetic-lead.estimates', () => {
  test('a /6 estimate stopped by a removed fallback note is sent with its identity after Undo', async () => {
    await withCwd(async (cwd) => {
      const labelled = pinned('1', '')
      const sealed = pinned('2', 'Resistor 10k')
      const later = { evidenceId: randomUUID(), versionId: randomUUID() }
      const otherLot = randomUUID()
      let version = '1'
      const {
        call: scripts,
        proposals,
        server,
      } = scripted([], [batchView(), batchView(), batchView()], [], {
        lotReplies: [
          { ok: true, id: lotId, revision: '3' },
          { ok: true, id: otherLot, revision: '3' },
        ],
        notes: { [sealed.versionId]: sealed.note },
        labels: {
          [labelled.versionId]: 'Photo 1: Crystal 16 MHz',
          [later.versionId]: 'Photo 3: Crystal 16 MHz ×4',
        },
      })
      let extending = false
      let removed = false
      const call = viewing(
        async (tool, args) => {
          if (removed && tool === 'fetch_evidence' && args.version_id === sealed.versionId) {
            return { ok: false, error: 'media_evidence_removed' }
          }
          const reply = await scripts(tool, args)
          // Review removes the fallback note's photo once the extended identity is accepted.
          const proposal = args.proposal as { subject_id?: string } | undefined
          if (extending && tool === 'propose' && proposal?.subject_id === lotId) {
            removed = true
          }
          return reply
        },
        server,
        () => ({
          ok: true,
          batch: {
            revision: '3',
            lots: [
              { id: lotId, observation_set_version: version },
              { id: otherLot, observation_set_version: '1' },
            ],
          },
        }),
      )
      await syntheticLeadTurn(call, leadInput([labelled, sealed], 6), cwd, [])

      extending = true
      version = '2'
      await syntheticLeadTurn(call, leadInput([labelled, sealed], 6), cwd, [deliveredNotice(later)])
      assert.ok((await saved(cwd)).pending.includes(lotId))
      const before = proposals.length

      extending = false
      removed = false
      await syntheticLeadTurn(call, leadInput([labelled, sealed], 6), cwd, [])

      const after = proposals.slice(before).filter((proposal) => proposal.subject_id === lotId)
      assert.strictEqual(after.length, 2)
      assert.strictEqual((after[1].quantity as { value: string }).value, '4')
    })
  })

  test('a /6 estimate made stale by removing its counted photo is sent again after Undo', async () => {
    await withCwd(async (cwd) => {
      const second: Photo = {
        evidenceId: randomUUID(),
        versionId: randomUUID(),
        note: 'LED 0603 red',
      }
      const [counted, survivor] = [randomUUID(), randomUUID()]
      let removed = false
      const {
        call: scripts,
        proposals,
        server,
      } = scripted([], [batchView(), batchView()], [], {
        recordReplies: [
          { ok: true, id: counted, revision: '2' },
          { ok: true, id: survivor, revision: '2' },
        ],
        notes: { [second.versionId]: second.note },
      })
      const call = removing(
        viewing(scripts, server, () =>
          removed
            ? {
                ok: true,
                batch: {
                  revision: '6',
                  lots: [{ id: lotId, observation_set_version: '2', observation_ids: [survivor] }],
                  observations: [{ id: survivor, operator_edited: false }],
                },
              }
            : batchView('1'),
        ),
        PHOTO.versionId,
        () => removed,
      )
      await syntheticLeadTurn(call, leadInput([PHOTO, second], 6), cwd, [])
      assert.ok(proposals.some((proposal) => 'quantity' in proposal))

      removed = true
      await syntheticLeadTurn(call, leadInput([PHOTO, second], 6), cwd, [legacyNotice()])
      assert.deepEqual((await saved(cwd)).pending, [lotId])
      const before = proposals.length

      removed = false
      await syntheticLeadTurn(call, leadInput([PHOTO, second], 6), cwd, [])

      const restated = proposals.slice(before)
      assert.strictEqual(restated.length, 2)
      assert.deepEqual(restated[1].quantity, { value: '5', status: 'estimated' })
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('a /6 estimate that fails after Undo restores its identity is retried on the next turn', async () => {
    await withCwd(async (cwd) => {
      let removed = false
      const {
        call: scripts,
        proposals,
        server,
      } = scripted(
        [],
        [batchView(), batchView()],
        [{ ok: true }, { ok: true }, { ok: true }, TOOL_FAILED],
      )
      const call = removing(
        viewing(scripts, server, () =>
          removed
            ? {
                ok: true,
                batch: {
                  revision: '6',
                  lots: [{ id: lotId, observation_set_version: '1', observation_ids: [] }],
                  observations: [],
                },
              }
            : batchView('1'),
        ),
        PHOTO.versionId,
        () => removed,
      )
      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])
      removed = true
      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [legacyNotice()])
      removed = false
      await expect(syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])).rejects.toThrow(
        /synthetic_estimate_refused/,
      )
      const before = proposals.length

      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

      const retried = proposals.slice(before)
      assert.strictEqual(retried.length, 1)
      assert.deepEqual(retried[0].quantity, { value: '5', status: 'estimated' })
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('a /6 estimate refused for a removal states the identity again, though Undo came first', async () => {
    await withCwd(async (cwd) => {
      const {
        call: scripts,
        proposals,
        server,
      } = scripted(
        [],
        [batchView(), batchView()],
        [{ ok: true }, { ok: false, error: 'media_evidence_removed' }],
      )
      // Undo lands before the lead reads again, so the read shows the photo back.
      const call = viewing(scripts, server, () => batchView('1'))

      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

      assert.strictEqual(proposals.length, 3)
      assert.strictEqual('quantity' in proposals[1], false)
      assert.deepEqual(proposals[2].quantity, { value: '5', status: 'estimated' })
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('a /6 count due after a removal is sent after Undo, though another photo gave one meanwhile', async () => {
    await withCwd(async (cwd) => {
      // Photos are read in version order, so the second gives the first estimate; it is removed.
      const fewer = pinned('4', 'LED 0603 red ×5')
      const more = pinned('5', 'LED 0603 red ×10')
      const [survivor, removedReading] = [randomUUID(), randomUUID()]
      let removed = false
      const {
        call: scripts,
        proposals,
        server,
      } = scripted([], [batchView(), batchView()], [], {
        recordReplies: [
          { ok: true, id: survivor, revision: '2' },
          { ok: true, id: removedReading, revision: '2' },
        ],
        notes: { [fewer.versionId]: fewer.note, [more.versionId]: more.note },
      })
      const call = removing(
        viewing(scripts, server, () =>
          removed
            ? {
                ok: true,
                batch: {
                  revision: '6',
                  lots: [{ id: lotId, observation_set_version: '2', observation_ids: [survivor] }],
                  observations: [{ id: survivor, operator_edited: false }],
                },
              }
            : batchView('1'),
        ),
        more.versionId,
        () => removed,
      )
      const quantities = () =>
        proposals.flatMap((proposal) =>
          'quantity' in proposal ? [(proposal.quantity as { value: string }).value] : [],
        )
      await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [])
      assert.deepEqual(quantities(), ['10'])

      removed = true
      await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [legacyNotice()])
      // The surviving photo's count stands in meanwhile.
      assert.deepEqual(quantities(), ['10', '5'])

      removed = false
      await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [])

      assert.strictEqual(quantities().at(-1), '10')
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('a /6 estimate check that finds a photo removed replans, though another read of it failed', async () => {
    await withCwd(async (cwd) => {
      // Two readings of one photo: Review removes it after the identity, and one of the two
      // estimate-time fetches fails outright.
      const twice: Photo = { ...pinned('6', ''), note: 'LED 0603 red ×5; LED 0603 red' }
      let identified = false
      let fetched = 0
      const {
        call: scripts,
        proposals,
        server,
      } = scripted([], [batchView(), batchView()], [], {
        notes: { [twice.versionId]: twice.note },
      })
      const call = viewing(
        async (tool, args) => {
          if (identified && tool === 'fetch_evidence') {
            fetched += 1
            return fetched === 1 ? TOOL_FAILED : { ok: false, error: 'media_evidence_removed' }
          }
          const reply = await scripts(tool, args)
          identified ||= tool === 'propose'
          return reply
        },
        server,
        () => batchView('1'),
      )

      await syntheticLeadTurn(call, leadInput([twice], 6), cwd, [])

      assert.strictEqual(proposals.length, 1)
      assert.strictEqual('quantity' in proposals[0], false)
      assert.deepEqual((await saved(cwd)).pending, [lotId])
    })
  })

  test('a /6 stand-in estimate that fails while the counted photo is removed is retried alone', async () => {
    await withCwd(async (cwd) => {
      const fewer = pinned('4', 'LED 0603 red ×5')
      const more = pinned('5', 'LED 0603 red ×10')
      const [survivor, removedReading] = [randomUUID(), randomUUID()]
      let removed = false
      let failStandIn = true
      const {
        call: scripts,
        proposals,
        server,
      } = scripted([], [batchView(), batchView()], [], {
        recordReplies: [
          { ok: true, id: survivor, revision: '2' },
          { ok: true, id: removedReading, revision: '2' },
        ],
        notes: { [fewer.versionId]: fewer.note, [more.versionId]: more.note },
      })
      const call = removing(
        viewing(
          async (tool, args) => {
            const proposal = args.proposal as { quantity?: { value: string } } | undefined
            if (removed && failStandIn && tool === 'propose' && proposal?.quantity?.value === '5') {
              failStandIn = false
              return TOOL_FAILED
            }
            return scripts(tool, args)
          },
          server,
          () =>
            removed
              ? {
                  ok: true,
                  batch: {
                    revision: '6',
                    lots: [
                      { id: lotId, observation_set_version: '2', observation_ids: [survivor] },
                    ],
                    observations: [{ id: survivor, operator_edited: false }],
                  },
                }
              : batchView('1'),
        ),
        more.versionId,
        () => removed,
      )
      await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [])

      removed = true
      await expect(
        syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [legacyNotice()]),
      ).rejects.toThrow(/synthetic_estimate_refused/)
      const before = proposals.length

      await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [])

      const retried = proposals.slice(before)
      assert.strictEqual(retried.length, 1)
      assert.deepEqual(retried[0].quantity, { value: '5', status: 'estimated' })
    })
  })

  test('a /6 lot whose counted reading Undo restores corrected sends no stand-in count on extension', async () => {
    await withCwd(async (cwd) => {
      const fewer = pinned('4', 'LED 0603 red ×5')
      const more = pinned('5', 'LED 0603 red ×10')
      const later = { evidenceId: randomUUID(), versionId: randomUUID() }
      const [survivor, removedReading] = [randomUUID(), randomUUID()]
      let stage: 'live' | 'removed' | 'corrected' = 'live'
      let version = '3'
      const {
        call: scripts,
        proposals,
        server,
      } = scripted([], [batchView(), batchView()], [], {
        recordReplies: [
          { ok: true, id: survivor, revision: '2' },
          { ok: true, id: removedReading, revision: '2' },
        ],
        notes: { [fewer.versionId]: fewer.note, [more.versionId]: more.note },
        labels: { [later.versionId]: 'Photo 9: LED 0603 red' },
      })
      const listing = (ids: string[], set: string): Reply => ({
        ok: true,
        batch: {
          revision: '6',
          lots: [{ id: lotId, observation_set_version: set, observation_ids: ids }],
          observations: ids.map((id) => ({ id, operator_edited: id === removedReading })),
        },
      })
      const call = removing(
        viewing(scripts, server, () => {
          if (stage === 'live') {
            return batchView('1')
          }
          if (stage === 'removed') {
            return listing([survivor], '2')
          }
          return listing([...server.observations.keys()], version)
        }),
        more.versionId,
        () => stage === 'removed',
      )
      const quantities = () =>
        proposals.flatMap((proposal) =>
          'quantity' in proposal ? [(proposal.quantity as { value: string }).value] : [],
        )
      await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [])
      stage = 'removed'
      await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [legacyNotice()])
      assert.deepEqual(quantities(), ['10', '5'])

      // Undo brings the counted photo back, but Review has corrected its reading.
      stage = 'corrected'
      await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [])
      const before = proposals.length

      version = '4'
      await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [deliveredNotice(later)])

      assert.ok(proposals.length > before)
      assert.deepEqual(quantities(), ['10', '5'])
    })
  })

  test('a /6 estimate check that finds the only reading removed does not fail on its fallback note', async () => {
    await withCwd(async (cwd) => {
      // The sealed photo is read first, so its lot forms and is published before the labelled one.
      const sealed = pinned('1', 'Resistor 10k')
      const labelled = pinned('2', '')
      const otherLot = randomUUID()
      const {
        call: scripts,
        proposals,
        server,
      } = scripted([], [batchView(), batchView(), batchView()], [], {
        lotReplies: [
          { ok: true, id: otherLot, revision: '3' },
          { ok: true, id: lotId, revision: '3' },
        ],
        notes: { [sealed.versionId]: sealed.note },
        labels: { [labelled.versionId]: 'Photo 1: Crystal 16 MHz ×4' },
      })
      // Review removes the labelled photo once its identity is accepted; the fallback's fetch fails.
      let removed = false
      const call = viewing(
        async (tool, args) => {
          if (removed && tool === 'fetch_evidence' && args.version_id === labelled.versionId) {
            return { ok: false, error: 'media_evidence_removed' }
          }
          if (removed && tool === 'fetch_evidence') {
            return TOOL_FAILED
          }
          const reply = await scripts(tool, args)
          const proposal = args.proposal as { subject_id?: string } | undefined
          removed ||= tool === 'propose' && proposal?.subject_id === lotId
          return reply
        },
        server,
        () => ({
          ok: true,
          batch: {
            revision: '3',
            lots: [
              { id: lotId, observation_set_version: '1' },
              { id: otherLot, observation_set_version: '1' },
            ],
          },
        }),
      )

      await syntheticLeadTurn(call, leadInput([sealed, labelled], 6), cwd, [])

      const ours = proposals.filter((proposal) => proposal.subject_id === lotId)
      assert.strictEqual(ours.length, 1)
      assert.strictEqual('quantity' in ours[0], false)
      assert.ok((await saved(cwd)).pending.includes(lotId))
    })
  })

  test('a /6 fallback note on a photo a reading check found removed is not fetched again', async () => {
    await withCwd(async (cwd) => {
      const labelled = pinned('1', '')
      const sealed = pinned('2', 'Crystal 16 MHz')
      let removed = false
      let refused = false
      const {
        call: scripts,
        proposals,
        server,
      } = scripted([], [batchView(), batchView()], [], {
        notes: { [sealed.versionId]: sealed.note },
        labels: { [labelled.versionId]: 'Photo 1: Crystal 16 MHz' },
      })
      // Review removes the sealed photo after the lead reads the batch; a second fetch of it fails.
      const call = viewing(
        async (tool, args) => {
          if (removed && tool === 'fetch_evidence' && args.version_id === sealed.versionId) {
            if (refused) {
              return TOOL_FAILED
            }
            refused = true
            return { ok: false, error: 'media_evidence_removed' }
          }
          return scripts(tool, args)
        },
        server,
        () => batchView(removed ? '2' : '1'),
      )
      await syntheticLeadTurn(call, leadInput([labelled, sealed], 6), cwd, [])
      const stated = proposals.length

      removed = true
      await syntheticLeadTurn(call, leadInput([labelled, sealed], 6), cwd, [legacyNotice()])

      assert.strictEqual(proposals.length, stated)
      assert.deepEqual((await saved(cwd)).pending, [lotId])
    })
  })

  test('a /6 Undo mark on a reading whose note Review then changed sends no stand-in count again', async () => {
    await withCwd(async (cwd) => {
      const fewer = pinned('4', 'LED 0603 red ×5')
      const more = pinned('5', 'LED 0603 red ×10')
      const later = { evidenceId: randomUUID(), versionId: randomUUID() }
      const [survivor, removedReading] = [randomUUID(), randomUUID()]
      let stage: 'live' | 'removed' | 'restored' = 'live'
      let version = '3'
      const notes: Record<string, string> = {
        [fewer.versionId]: fewer.note,
        [more.versionId]: more.note,
      }
      const {
        call: scripts,
        proposals,
        server,
      } = scripted([], [batchView(), batchView()], [], {
        recordReplies: [
          { ok: true, id: survivor, revision: '2' },
          { ok: true, id: removedReading, revision: '2' },
        ],
        notes,
        labels: { [later.versionId]: 'Photo 9: LED 0603 red' },
      })
      const listing = (ids: string[], set: string): Reply => ({
        ok: true,
        batch: {
          revision: '6',
          lots: [{ id: lotId, observation_set_version: set, observation_ids: ids }],
          observations: ids.map((id) => ({ id, operator_edited: false })),
        },
      })
      const call = removing(
        viewing(scripts, server, () => {
          if (stage === 'live') {
            return batchView('1')
          }
          return stage === 'removed'
            ? listing([survivor], '2')
            : listing([...server.observations.keys()], version)
        }),
        more.versionId,
        () => stage === 'removed',
      )
      const quantities = () =>
        proposals.flatMap((proposal) =>
          'quantity' in proposal ? [(proposal.quantity as { value: string }).value] : [],
        )
      await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [])
      stage = 'removed'
      await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [legacyNotice()])
      assert.deepEqual(quantities(), ['10', '5'])

      // Undo brings the counted photo back, and Review edits its note before the lead runs.
      stage = 'restored'
      notes[more.versionId] = 'LED 0603 red'
      await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [])

      version = '4'
      await syntheticLeadTurn(call, leadInput([fewer, more], 6), cwd, [deliveredNotice(later)])

      assert.deepEqual(quantities(), ['10', '5'])
    })
  })

  test('a /6 estimate refused for a removal is not sent again over a later operator edit', async () => {
    await withCwd(async (cwd) => {
      const counted = pinned('1', 'LED 0603 red ×5')
      const plain = pinned('2', 'LED 0603 red')
      const later = { evidenceId: randomUUID(), versionId: randomUUID() }
      const [countedReading, plainReading] = [randomUUID(), randomUUID()]
      let laterReading = ''
      let stage: 'first' | 'extended' | 'removed' | 'restored' = 'first'
      const {
        call: scripts,
        proposals,
        server,
      } = scripted([], [batchView(), batchView()], [], {
        recordReplies: [
          { ok: true, id: countedReading, revision: '2' },
          { ok: true, id: plainReading, revision: '2' },
        ],
        notes: { [counted.versionId]: counted.note, [plain.versionId]: plain.note },
        labels: { [later.versionId]: 'Photo 3: LED 0603 red ×10' },
      })
      // Review removes the counted photo just before the new estimate, and corrects the later
      // reading before the lead reads again.
      const view = (): Reply => {
        if (stage === 'first' || stage === 'extended') {
          return batchView(stage === 'first' ? '1' : '2')
        }
        const ids = [...server.observations.keys()].filter(
          (id) => stage === 'restored' || id !== countedReading,
        )
        return {
          ok: true,
          batch: {
            revision: '6',
            lots: [
              {
                id: lotId,
                observation_set_version: stage === 'removed' ? '3' : '4',
                observation_ids: ids,
              },
            ],
            observations: ids.map((id) => ({ id, operator_edited: id === laterReading })),
          },
        }
      }
      const call = removing(
        viewing(
          async (tool, args) => {
            const proposal = args.proposal as { quantity?: { value: string } } | undefined
            if (stage === 'extended' && tool === 'propose' && proposal?.quantity?.value === '10') {
              stage = 'removed'
              return { ok: false, error: 'media_evidence_removed' }
            }
            const reply = await scripts(tool, args)
            if (tool === 'record_observation' && args.evidence_version_id === later.versionId) {
              laterReading = String(reply.id)
            }
            return reply
          },
          server,
          view,
        ),
        counted.versionId,
        () => stage === 'removed',
      )
      const quantities = () =>
        proposals.flatMap((proposal) =>
          'quantity' in proposal ? [(proposal.quantity as { value: string }).value] : [],
        )
      await syntheticLeadTurn(call, leadInput([counted, plain], 6), cwd, [])
      assert.deepEqual(quantities(), ['5'])

      stage = 'extended'
      await syntheticLeadTurn(call, leadInput([counted, plain], 6), cwd, [deliveredNotice(later)])
      assert.deepEqual(quantities(), ['5'])
      assert.deepEqual((await saved(cwd)).pending, [lotId])

      stage = 'restored'
      await syntheticLeadTurn(call, leadInput([counted, plain], 6), cwd, [])

      // The operator edited the newest count, so the lot's count is theirs.
      assert.deepEqual(quantities(), ['5'])
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })
})
