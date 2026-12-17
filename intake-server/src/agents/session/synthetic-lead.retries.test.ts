import { useSystemClock } from '#test/support/clocks.ts'
// The synthetic lead's retries: failed reads and turns, and what a later turn picks up.
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { syntheticLeadTurn } from '#/agents/session/synthetic-lead.ts'
import {
  EMPTY_BATCH,
  LOT_PAGE,
  PHOTO,
  type Photo,
  type Reply,
  TOOL_FAILED,
  batchView,
  citedIn,
  evidenceId,
  leadInput,
  lotId,
  saved,
  scripted,
  versionId,
  withCwd,
} from '#test/support/synthetic-lead-world.ts'

useSystemClock()

describe('synthetic-lead.retries', () => {
  test('a batch read the server failed is tried again, so the identity cites its observation set', async () => {
    await withCwd(async (cwd) => {
      const { call, proposals } = scripted([TOOL_FAILED, LOT_PAGE])
      await syntheticLeadTurn(call, leadInput(), cwd, [])
      assert.strictEqual(proposals.length, 1)
      const reliesOn = proposals[0].relies_on as { sources: Record<string, unknown>[] }
      assert.ok(
        reliesOn.sources.some(
          (source) =>
            source.kind === 'observation_set' && source.lot_id === lotId && source.version === '1',
        ),
      )
    })
  })

  test('a batch read that keeps failing is tried three times, then fails the turn unpublished', async () => {
    await withCwd(async (cwd) => {
      const { call, proposals, batchReads } = scripted([TOOL_FAILED, TOOL_FAILED, TOOL_FAILED])
      await expect(syntheticLeadTurn(call, leadInput(), cwd, [])).rejects.toThrow(
        /synthetic_batch_read_failed/,
      )
      // The turn's opening read, then three tries after the lot forms.
      assert.strictEqual(batchReads.length, 4)
      assert.strictEqual(proposals.length, 0)
    })
  })

  test('an opening batch read that keeps failing fails the turn before examining anything', async () => {
    await withCwd(async (cwd) => {
      const { call, proposals, batchReads } = scripted([], [TOOL_FAILED, TOOL_FAILED, TOOL_FAILED])
      await expect(syntheticLeadTurn(call, leadInput(), cwd, [])).rejects.toThrow(
        /synthetic_batch_read_failed/,
      )
      assert.strictEqual(batchReads.length, 3)
      assert.strictEqual(proposals.length, 0)
    })
  })

  test('a turn that fails after forming its lot leaves it to the next turn, which publishes once', async () => {
    await withCwd(async (cwd) => {
      // Three failed reads end the first turn; the next two turns each open on the formed lot.
      const { call, proposals, tools } = scripted([
        TOOL_FAILED,
        TOOL_FAILED,
        TOOL_FAILED,
        LOT_PAGE,
        LOT_PAGE,
        LOT_PAGE,
      ])
      const writes = () =>
        tools.filter((tool) => tool === 'record_observation' || tool === 'propose_lot').length
      await expect(syntheticLeadTurn(call, leadInput(), cwd, [])).rejects.toThrow(
        /synthetic_batch_read_failed/,
      )
      const formed = writes()
      assert.ok(formed > 0)

      await syntheticLeadTurn(call, leadInput(), cwd, [])
      await syntheticLeadTurn(call, leadInput(), cwd, [])

      // The restarted turn examined nothing again and published the identity exactly once.
      assert.strictEqual(writes(), formed)
      assert.strictEqual(proposals.length, 1)
    })
  })

  test('a notice redelivered after a failed turn is not examined again', async () => {
    await withCwd(async (cwd) => {
      const delivered = randomUUID()
      // A delivered photo's note was not sealed, so its item is read from its label to be cited.
      const { call, proposals, tools } = scripted(
        [LOT_PAGE, LOT_PAGE, TOOL_FAILED, TOOL_FAILED, TOOL_FAILED, LOT_PAGE, LOT_PAGE],
        [EMPTY_BATCH],
        [],
        { labels: { [delivered]: `Photo 2: ${PHOTO.note}` } },
      )
      const writes = () => tools.filter((tool) => tool === 'record_observation').length
      const notice = {
        id: randomUUID(),
        seq: '1',
        kind: 'evidence',
        payload: { evidence_id: randomUUID(), version_id: delivered },
      }
      await syntheticLeadTurn(call, leadInput(), cwd, [])
      await expect(syntheticLeadTurn(call, leadInput(), cwd, [notice])).rejects.toThrow(
        /synthetic_batch_read_failed/,
      )
      const recorded = writes()

      await syntheticLeadTurn(call, leadInput(), cwd, [notice])

      assert.strictEqual(writes(), recorded)
      assert.strictEqual(proposals.length, 2)
    })
  })

  test('an identity carried from a failed turn is dropped once its lot has gone', async () => {
    await withCwd(async (cwd) => {
      const gone: Reply = { ok: true, brief: { revision: '4', entries: [], next_page_token: null } }
      const { call, proposals, batchReads } = scripted([
        TOOL_FAILED,
        TOOL_FAILED,
        TOOL_FAILED,
        gone,
        gone,
        gone,
      ])
      await expect(syntheticLeadTurn(call, leadInput(), cwd, [])).rejects.toThrow(
        /synthetic_batch_read_failed/,
      )

      // The lot was retired meanwhile: the next turn drops its identity, and the one after has none.
      await syntheticLeadTurn(call, leadInput(), cwd, [])
      await syntheticLeadTurn(call, leadInput(), cwd, [])

      assert.strictEqual(proposals.length, 0)
      assert.strictEqual(batchReads.length, 7)
    })
  })

  test('a notice examined by a failed opening turn is not examined again on retry', async () => {
    await withCwd(async (cwd) => {
      const { call, proposals, tools } = scripted([
        TOOL_FAILED,
        TOOL_FAILED,
        TOOL_FAILED,
        LOT_PAGE,
        LOT_PAGE,
      ])
      const recorded = () => tools.filter((tool) => tool === 'record_observation').length
      // A photo added after the input was sealed.
      const notice = {
        id: randomUUID(),
        seq: '1',
        kind: 'evidence',
        payload: { evidence_id: randomUUID(), version_id: randomUUID() },
      }
      await expect(syntheticLeadTurn(call, leadInput(), cwd, [notice])).rejects.toThrow(
        /synthetic_batch_read_failed/,
      )
      const opening = recorded()

      await syntheticLeadTurn(call, leadInput(), cwd, [notice])

      assert.strictEqual(opening, 2)
      assert.strictEqual(recorded(), opening)
      assert.strictEqual(proposals.length, 1)
    })
  })

  test('a carried identity the server failed to take stays pending for a later turn', async () => {
    await withCwd(async (cwd) => {
      const { call, proposals } = scripted(
        [TOOL_FAILED, TOOL_FAILED, TOOL_FAILED, LOT_PAGE, LOT_PAGE, LOT_PAGE, LOT_PAGE],
        [EMPTY_BATCH],
        [TOOL_FAILED],
      )
      await expect(syntheticLeadTurn(call, leadInput(), cwd, [])).rejects.toThrow(
        /synthetic_batch_read_failed/,
      )
      // The resumed turn's publication fails on the server, which may pass, so the turn fails.
      await expect(syntheticLeadTurn(call, leadInput(), cwd, [])).rejects.toThrow(
        /synthetic_identity_refused/,
      )

      await syntheticLeadTurn(call, leadInput(), cwd, [])

      assert.strictEqual(proposals.length, 1)
    })
  })

  test('a photo sealed after a failed turn is examined when the attempt is replaced', async () => {
    await withCwd(async (cwd) => {
      const later: Photo = {
        evidenceId: randomUUID(),
        versionId: randomUUID(),
        note: 'LED 0603 red',
      }
      const { call, proposals, tools } = scripted([
        TOOL_FAILED,
        TOOL_FAILED,
        TOOL_FAILED,
        LOT_PAGE,
        LOT_PAGE,
      ])
      const recorded = () => tools.filter((tool) => tool === 'record_observation').length
      await expect(syntheticLeadTurn(call, leadInput(), cwd, [])).rejects.toThrow(
        /synthetic_batch_read_failed/,
      )

      // Start fresh seals every ready photo, including one that has had no notice.
      await syntheticLeadTurn(call, leadInput([PHOTO, later]), cwd, [])

      assert.strictEqual(recorded(), 2)
      assert.strictEqual(proposals.length, 1)
    })
  })

  test('an item whose recording failed is recorded on a later turn, and no other twice', async () => {
    await withCwd(async (cwd) => {
      const notice = (version: string) => ({
        id: randomUUID(),
        seq: '1',
        kind: 'evidence',
        payload: { evidence_id: randomUUID(), version_id: version },
      })
      const [first, second] = [notice(randomUUID()), notice(randomUUID())]
      const { call, proposals, tools } = scripted(
        [LOT_PAGE, LOT_PAGE, TOOL_FAILED, TOOL_FAILED, TOOL_FAILED, LOT_PAGE, LOT_PAGE],
        [EMPTY_BATCH],
        [],
        // The opening photo records; the first notice's item fails on the server. Delivered photos
        // are read from their labels, since their notes were not sealed.
        {
          recordReplies: [undefined, TOOL_FAILED],
          labels: Object.fromEntries(
            [first, second].map((item) => [item.payload.version_id, `Photo: ${PHOTO.note}`]),
          ),
        },
      )
      const recorded = () => tools.filter((tool) => tool === 'record_observation').length
      await syntheticLeadTurn(call, leadInput(), cwd, [])
      await expect(syntheticLeadTurn(call, leadInput(), cwd, [first, second])).rejects.toThrow(
        /synthetic_batch_read_failed/,
      )
      const before = recorded()

      await syntheticLeadTurn(call, leadInput(), cwd, [first, second])

      // Only the failed item is recorded again. The new identity replaces the first, so it cites
      // the opening photo's item and both notices'.
      assert.strictEqual(recorded(), before + 1)
      assert.strictEqual(proposals.length, 2)
      const markings = proposals[1].markings as unknown[]
      assert.strictEqual(markings.length, 3)
    })
  })

  test('a later photo without a count keeps the count a failed turn left unpublished', async () => {
    await withCwd(async (cwd) => {
      const counted: Photo = { evidenceId, versionId, note: 'LED 0603 red ×500' }
      const plain = { evidenceId: randomUUID(), versionId: randomUUID() }
      const { call, proposals } = scripted(
        [TOOL_FAILED, TOOL_FAILED, TOOL_FAILED, LOT_PAGE, LOT_PAGE],
        [EMPTY_BATCH],
        [],
        { notes: { [versionId]: counted.note, [plain.versionId]: 'LED 0603 red' } },
      )
      await expect(syntheticLeadTurn(call, leadInput([counted]), cwd, [])).rejects.toThrow(
        /synthetic_batch_read_failed/,
      )

      await syntheticLeadTurn(call, leadInput([counted]), cwd, [
        {
          id: randomUUID(),
          seq: '1',
          kind: 'evidence',
          payload: { evidence_id: plain.evidenceId, version_id: plain.versionId },
        },
      ])

      assert.strictEqual(proposals.length, 1)
      assert.deepEqual((proposals[0].quantity as { value: string }).value, '500')
    })
  })

  test('a notice whose photo the server failed to fetch fails the turn, so it comes again', async () => {
    await withCwd(async (cwd) => {
      const notice = {
        id: randomUUID(),
        seq: '1',
        kind: 'evidence',
        payload: { evidence_id: randomUUID(), version_id: randomUUID() },
      }
      // The opening photo fetches; the notice's photo fails on the server once.
      const opening = {
        ok: true,
        pages: [{ page: 1, width: 100, height: 100 }],
        evidence_note: PHOTO.note,
      }
      const { call, tools } = scripted(
        [LOT_PAGE, LOT_PAGE, LOT_PAGE, LOT_PAGE],
        [EMPTY_BATCH],
        [],
        {
          fetchReplies: [opening, TOOL_FAILED],
        },
      )
      const recorded = () => tools.filter((tool) => tool === 'record_observation').length
      await syntheticLeadTurn(call, leadInput(), cwd, [])
      await expect(syntheticLeadTurn(call, leadInput(), cwd, [notice])).rejects.toThrow(
        /synthetic_examination_incomplete/,
      )
      const before = recorded()

      await syntheticLeadTurn(call, leadInput(), cwd, [notice])

      assert.strictEqual(recorded(), before + 1)
    })
  })

  test('an item list is kept as first read, so a note edited before a retry cannot shift it', async () => {
    await withCwd(async (cwd) => {
      const photo = { evidenceId: randomUUID(), versionId: randomUUID() }
      const notice = {
        id: randomUUID(),
        seq: '1',
        kind: 'evidence',
        payload: { evidence_id: photo.evidenceId, version_id: photo.versionId },
      }
      const notes: Record<string, string> = { [photo.versionId]: 'LED 0603 red; 16 MHz crystal' }
      const { call, markings } = scripted(
        [LOT_PAGE, LOT_PAGE, LOT_PAGE, LOT_PAGE, LOT_PAGE],
        [EMPTY_BATCH],
        [],
        // The opening photo records, then the notice's first item; its second fails on the server.
        { recordReplies: [undefined, undefined, TOOL_FAILED], notes },
      )
      await syntheticLeadTurn(call, leadInput(), cwd, [])
      await expect(syntheticLeadTurn(call, leadInput(), cwd, [notice])).rejects.toThrow(
        /synthetic_examination_incomplete/,
      )
      notes[photo.versionId] = '16 MHz crystal; LED 0603 red'
      markings.length = 0

      await syntheticLeadTurn(call, leadInput(), cwd, [notice])

      assert.deepEqual(markings, ['16 MHz crystal'])
    })
  })

  for (const [moved, expected] of [
    [false, 2],
    [true, 3],
  ] as const) {
    test(`a /6 estimate retried ${moved ? 'after the lot moved on restates' : 'on the same set keeps'} its identity`, async () => {
      await withCwd(async (cwd) => {
        // The identity publishes and the estimate fails on the server; the retry sees the lot
        // unchanged, or with another observation in its set.
        const { call, proposals } = scripted(
          [
            batchView('1'),
            batchView('1'),
            batchView('1'),
            batchView(moved ? '2' : '1'),
            batchView(moved ? '2' : '1'),
          ],
          // The second read plans the counted lot.
          [batchView(), batchView()],
          [{ ok: true }, TOOL_FAILED],
        )
        await expect(syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])).rejects.toThrow(
          /synthetic_estimate_refused/,
        )

        await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

        assert.strictEqual(proposals.length, expected)
        assert.strictEqual(proposals.filter((proposal) => 'quantity' in proposal).length, 1)
      })
    })
  }

  test('a notice delivered to an opening turn whose first read failed is examined on retry', async () => {
    await withCwd(async (cwd) => {
      const version = randomUUID()
      const notice = {
        id: randomUUID(),
        seq: '1',
        kind: 'evidence',
        payload: { evidence_id: randomUUID(), version_id: version },
      }
      const { call, versions } = scripted(
        [LOT_PAGE],
        [TOOL_FAILED, TOOL_FAILED, TOOL_FAILED, EMPTY_BATCH],
      )
      await expect(syntheticLeadTurn(call, leadInput(), cwd, [notice])).rejects.toThrow(
        /synthetic_batch_read_failed/,
      )

      await syntheticLeadTurn(call, leadInput(), cwd, [notice])

      assert.deepEqual(versions, [versionId, version])
    })
  })

  test('a photo whose first fetch is uncertain is read on the replacement attempt', async () => {
    await withCwd(async (cwd) => {
      const { call, lotCalls, tools } = scripted([LOT_PAGE], [EMPTY_BATCH, EMPTY_BATCH], [], {
        fetchReplies: [{ ok: false, error: 'outcome_uncertain' }],
      })
      await expect(syntheticLeadTurn(call, leadInput(), cwd, [])).rejects.toThrow(
        /synthetic_examination_incomplete/,
      )
      assert.strictEqual((await saved(cwd)).examined.includes(PHOTO.versionId), false)

      await syntheticLeadTurn(call, leadInput(), cwd, [])

      assert.strictEqual(tools.filter((tool) => tool === 'record_observation').length, 1)
      assert.strictEqual(lotCalls.length, 1)
    })
  })

  test('a refused batch read fails the turn at once', async () => {
    await withCwd(async (cwd) => {
      const { call, proposals } = scripted([{ ok: false, error: 'tool_not_allowed' }, LOT_PAGE])
      await expect(syntheticLeadTurn(call, leadInput(), cwd, [])).rejects.toThrow(
        /synthetic_batch_read_failed/,
      )
      assert.strictEqual(proposals.length, 0)
    })
  })

  test('a formed lot missing from the batch read fails the turn by name', async () => {
    await withCwd(async (cwd) => {
      const { call, proposals } = scripted([
        { ok: true, brief: { revision: '3', entries: [], next_page_token: null } },
      ])
      await expect(syntheticLeadTurn(call, leadInput(), cwd, [])).rejects.toThrow(
        /synthetic_lot_version_unread/,
      )
      assert.strictEqual(proposals.length, 0)
    })
  })

  test('a page token for a view no longer kept starts the batch read over', async () => {
    await withCwd(async (cwd) => {
      // The first page's lot version is from the view that is gone, so it must not be kept.
      const stalePage = {
        ok: true,
        brief: {
          revision: '2',
          entries: [{ kind: 'lot', lot_id: lotId, observation_set_version: '9' }],
          next_page_token: 'next',
        },
      }
      const { call, proposals, batchReads } = scripted([
        stalePage,
        { ok: false, error: 'brief_revision_unavailable' },
        LOT_PAGE,
      ])
      await syntheticLeadTurn(call, leadInput(), cwd, [])
      // The turn's opening read, then the first page, the expired token and a fresh start.
      assert.deepEqual(batchReads, [{}, {}, { page_token: 'next' }, {}])
      assert.strictEqual(proposals.length, 1)
      const reliesOn = proposals[0].relies_on as { sources: Record<string, unknown>[] }
      const sets = reliesOn.sources.filter((source) => source.kind === 'observation_set')
      assert.deepEqual(sets, [{ kind: 'observation_set', lot_id: lotId, version: '1' }])
    })
  })

  test('a /7 brief that changes while it is paged is read again from the start', async () => {
    await withCwd(async (cwd) => {
      const reading = randomUUID()
      // Paged as Review removed and restored a photo: the lot lost the member this page lists.
      const mixed: Reply = {
        exact: true,
        ok: true,
        brief: {
          revision: '4',
          entries: [
            { kind: 'lot', lot_id: lotId, observation_set_version: '1', observation_ids: [] },
            { kind: 'observation', observation: { id: reading, revision: '2' } },
          ],
          next_page_token: null,
          newer: { revision: '5' },
        },
      }
      const { call, proposals, batchReads } = scripted([mixed, LOT_PAGE], [EMPTY_BATCH], [], {
        recordReplies: [{ ok: true, id: reading, revision: '2' }],
      })

      await syntheticLeadTurn(call, leadInput(), cwd, [])

      assert.strictEqual(batchReads.length, 3)
      assert.deepEqual(citedIn(proposals[0]), [reading])
    })
  })
})
