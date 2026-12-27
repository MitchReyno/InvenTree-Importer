import { useSystemClock } from '#test/support/clocks.ts'
// The synthetic lead's stale proposals, and which observations an identity cites.
import { assert, expect, test, describe } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { sha256Hex } from '@invimport/test-kit'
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
  citedIn,
  deliveredNotice,
  leadInput,
  lotId,
  noteIdOf,
  page,
  saved,
  scripted,
  viewing,
  withCwd,
} from '#test/support/synthetic-lead-world.ts'

useSystemClock()

describe('synthetic-lead.stale', () => {
  test('a stale lot proposal is planned again on a fresh read within the turn', async () => {
    await withCwd(async (cwd) => {
      const { call, proposals, lotCalls } = scripted([page('6'), LOT_PAGE], [EMPTY_BATCH], [], {
        lotReplies: [STALE],
      })

      await syntheticLeadTurn(call, leadInput(), cwd, [])

      assert.strictEqual(lotCalls.length, 2)
      assert.strictEqual(lotCalls[1].base_revision, '6')
      assert.strictEqual(proposals.length, 1)
    })
  })

  test('a stale proposal to extend a lot Review retired forms a new lot instead', async () => {
    await withCwd(async (cwd) => {
      const later = { evidenceId: randomUUID(), versionId: randomUUID() }
      const retired = page('6', [
        { kind: 'lot', lot_id: lotId, observation_set_version: '1', retired: true },
      ])
      const replacement = randomUUID()
      const replaced = page('7', [
        { kind: 'lot', lot_id: lotId, observation_set_version: '1', retired: true },
        { kind: 'lot', lot_id: replacement, observation_set_version: '1' },
      ])
      const { call, lotCalls, proposals } = scripted(
        [LOT_PAGE, LOT_PAGE, retired, replaced],
        [EMPTY_BATCH],
        [],
        {
          lotReplies: [
            { ok: true, id: lotId, revision: '3' },
            STALE,
            { ok: true, id: replacement, revision: '7' },
          ],
          labels: { [later.versionId]: 'Photo 2: LED 0603 red' },
        },
      )
      await syntheticLeadTurn(call, leadInput(), cwd, [])

      await syntheticLeadTurn(call, leadInput(), cwd, [
        {
          id: randomUUID(),
          seq: '1',
          kind: 'evidence',
          payload: { evidence_id: later.evidenceId, version_id: later.versionId },
        },
      ])

      assert.strictEqual(lotCalls[1].lot_id, lotId)
      assert.strictEqual(lotCalls[2].lot_id, undefined)
      assert.strictEqual(lotCalls[2].label, 'led 0603 red')
      assert.strictEqual(proposals.length, 2)
      assert.strictEqual(proposals[1].subject_id, replacement)
    })
  })

  test('a lot proposal still stale after the budget is left for a later turn', async () => {
    await withCwd(async (cwd) => {
      const { call, proposals, lotCalls, tools } = scripted(
        [EMPTY_BATCH, EMPTY_BATCH, EMPTY_BATCH, LOT_PAGE],
        [EMPTY_BATCH],
        [],
        { lotReplies: [STALE, STALE, STALE] },
      )
      const recorded = () => tools.filter((tool) => tool === 'record_observation').length
      await expect(syntheticLeadTurn(call, leadInput(), cwd, [])).rejects.toThrow(
        /synthetic_examination_incomplete/,
      )
      assert.strictEqual(lotCalls.length, 3)
      assert.deepEqual((await saved(cwd)).examined, [])

      await syntheticLeadTurn(call, leadInput(), cwd, [])

      assert.strictEqual(recorded(), 1)
      assert.deepEqual(lotCalls[3].observation_ids, lotCalls[0].observation_ids)
      assert.strictEqual(proposals.length, 1)
    })
  })

  test('a lot proposal Review only took as a suggestion publishes no identity', async () => {
    await withCwd(async (cwd) => {
      const { call, proposals } = scripted([LOT_PAGE], [EMPTY_BATCH], [], {
        lotReplies: [{ ok: true, id: lotId, revision: '3', suggested: true }],
      })

      await syntheticLeadTurn(call, leadInput(), cwd, [])

      assert.strictEqual(proposals.length, 0)
    })
  })

  test('an identity cites only the observations that joined the lot', async () => {
    await withCwd(async (cwd) => {
      const second: Photo = {
        evidenceId: randomUUID(),
        versionId: randomUUID(),
        note: 'LED 0603 red',
      }
      const [joined, onlySuggested] = [randomUUID(), randomUUID()]
      const read = page('3', [
        { kind: 'lot', lot_id: lotId, observation_set_version: '2', observation_ids: [joined] },
      ])
      const { call, proposals } = scripted([read], [EMPTY_BATCH], [], {
        recordReplies: [
          { ok: true, id: joined, revision: '2' },
          { ok: true, id: onlySuggested, revision: '2' },
        ],
        lotReplies: [{ ok: true, id: lotId, revision: '3', suggested: true }],
        notes: { [second.versionId]: second.note },
      })

      await syntheticLeadTurn(call, leadInput([PHOTO, second]), cwd, [])

      assert.strictEqual(proposals.length, 1)
      const cited = (proposals[0].markings as { observation_id: string }[]).map(
        (marking) => marking.observation_id,
      )
      assert.deepEqual(cited, [joined])
      const relied = (
        proposals[0].relies_on as { sources: { kind: string; evidence_observation_id?: string }[] }
      ).sources
        .filter((source) => source.kind === 'evidence_observation')
        .map((source) => source.evidence_observation_id)
      assert.deepEqual(relied, [joined])
    })
  })

  test('a lot only suggested, with no set, settles without an identity or a failure', async () => {
    await withCwd(async (cwd) => {
      const unset = page('3', [{ kind: 'lot', lot_id: lotId, observation_set_version: null }])
      const { call, proposals } = scripted([unset], [EMPTY_BATCH], [], {
        lotReplies: [{ ok: true, id: lotId, revision: '3', suggested: true }],
      })

      await syntheticLeadTurn(call, leadInput(), cwd, [])

      assert.strictEqual(proposals.length, 0)
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('a retired lot that keeps its members takes no identity', async () => {
    await withCwd(async (cwd) => {
      const retired = page('3', [
        { kind: 'lot', lot_id: lotId, observation_set_version: '1', retired: true },
      ])
      const { call, proposals } = scripted([retired])

      await syntheticLeadTurn(call, leadInput(), cwd, [])

      assert.strictEqual(proposals.length, 0)
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('an observation Review changed after it was recorded is not cited at its old revision', async () => {
    await withCwd(async (cwd) => {
      const moved = randomUUID()
      const read = page('4', [
        { kind: 'lot', lot_id: lotId, observation_set_version: '2' },
        { kind: 'observation', observation: { id: moved, revision: '4', operator_edited: true } },
      ])
      const { call, proposals } = scripted([read], [EMPTY_BATCH], [], {
        recordReplies: [{ ok: true, id: moved, revision: '2' }],
      })

      await syntheticLeadTurn(call, leadInput(), cwd, [])

      assert.strictEqual(proposals.length, 0)
    })
  })

  test('a /7 identity cites an observation listed on an earlier page than its lot', async () => {
    await withCwd(async (cwd) => {
      const observed = randomUUID()
      const first: Reply = {
        exact: true,
        ok: true,
        brief: {
          revision: '3',
          entries: [
            { kind: 'observation', observation: { id: observed, revision: '2' } },
            {
              kind: 'note',
              note_id: noteIdOf(PHOTO),
              evidence_id: PHOTO.evidenceId,
              text_sha256: createHash('sha256').update(PHOTO.note).digest('hex'),
            },
          ],
          next_page_token: 'next',
        },
      }
      const second: Reply = {
        exact: true,
        ok: true,
        brief: {
          revision: '3',
          entries: [
            {
              kind: 'lot',
              lot_id: lotId,
              observation_set_version: '1',
              observation_ids: [observed],
            },
          ],
          next_page_token: null,
        },
      }
      const { call, proposals } = scripted([first, second], [EMPTY_BATCH], [], {
        recordReplies: [{ ok: true, id: observed, revision: '2' }],
      })

      await syntheticLeadTurn(call, leadInput(), cwd, [])

      assert.strictEqual(proposals.length, 1)
      const relied = (
        proposals[0].relies_on as {
          sources: { kind: string; evidence_observation_id?: string; revision?: string }[]
        }
      ).sources.filter((source) => source.kind === 'evidence_observation')
      assert.deepEqual(relied, [
        { kind: 'evidence_observation', evidence_observation_id: observed, revision: '2' },
      ])
    })
  })

  test('revisions from a brief view that expired mid-read are not used', async () => {
    await withCwd(async (cwd) => {
      const observed = randomUUID()
      const lot = {
        kind: 'lot',
        lot_id: lotId,
        observation_set_version: '1',
        observation_ids: [observed],
      }
      const abandoned: Reply = {
        exact: true,
        ok: true,
        brief: {
          revision: '3',
          entries: [{ kind: 'observation', observation: { id: observed, revision: '2' } }],
          next_page_token: 'gone',
        },
      }
      const expired: Reply = { ok: false, error: 'brief_revision_unavailable' }
      // The fresh view lists the lot and the photo's note but not the observation, so its revision
      // is unknown.
      const fresh: Reply = {
        exact: true,
        ok: true,
        brief: {
          revision: '4',
          entries: [
            lot,
            {
              kind: 'note',
              note_id: noteIdOf(PHOTO),
              evidence_id: PHOTO.evidenceId,
              text_sha256: sha256Hex(PHOTO.note),
            },
          ],
          next_page_token: null,
        },
      }
      const { call, proposals } = scripted([abandoned, expired, fresh], [EMPTY_BATCH], [], {
        recordReplies: [{ ok: true, id: observed, revision: '2' }],
      })

      await syntheticLeadTurn(call, leadInput(), cwd, [])

      assert.strictEqual(proposals.length, 0)
    })
  })

  test('a stale publication keeps a carried lot pending for a replacement attempt', async () => {
    await withCwd(async (cwd) => {
      const observed = randomUUID()
      // Review regrouped the lot before the replacement attempt read it.
      const regrouped = page('5', [{ kind: 'lot', lot_id: lotId, observation_set_version: '2' }])
      const { call, proposals } = scripted(
        [LOT_PAGE, LOT_PAGE, LOT_PAGE, LOT_PAGE, regrouped],
        [EMPTY_BATCH],
        [TOOL_FAILED, STALE],
        { recordReplies: [{ ok: true, id: observed, revision: '2' }] },
      )
      await expect(syntheticLeadTurn(call, leadInput(), cwd, [])).rejects.toThrow(
        /synthetic_identity_refused/,
      )
      // Carried now, the lot's identity is refused as stale, which is not final.
      await expect(syntheticLeadTurn(call, leadInput(), cwd, [])).rejects.toThrow(
        /synthetic_identity_refused/,
      )
      assert.deepEqual((await saved(cwd)).pending, [lotId])

      await syntheticLeadTurn(call, leadInput(), cwd, [])

      assert.strictEqual(proposals.length, 1)
      const sources = (proposals[0].relies_on as { sources: Record<string, unknown>[] }).sources
      assert.deepEqual(
        sources.filter((source) => source.kind !== 'note'),
        [
          { kind: 'observation_set', lot_id: lotId, version: '2' },
          { kind: 'evidence_observation', evidence_observation_id: observed, revision: '2' },
        ],
      )
    })
  })

  test('observations on a photo Review removed are not sent to form a lot', async () => {
    await withCwd(async (cwd) => {
      // The photo was removed after its item was recorded, so the read lists no observations.
      const removed: Reply = { ok: true, batch: { revision: '4', lots: [], observations: [] } }
      const { call, lotCalls } = scripted([batchView('1')], [batchView(), removed])

      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

      assert.strictEqual(lotCalls.length, 0)
    })
  })

  test('a lot is formed from the observations whose photos Review kept', async () => {
    await withCwd(async (cwd) => {
      const second: Photo = {
        evidenceId: randomUUID(),
        versionId: randomUUID(),
        note: 'LED 0603 red',
      }
      const [kept, removed] = [randomUUID(), randomUUID()]
      // The lot proposal is stale; the re-read no longer lists the removed photo's observation.
      const reread: Reply = {
        exact: true,
        ok: true,
        brief: {
          revision: '6',
          entries: [{ kind: 'observation', observation: { id: kept, revision: '2' } }],
          next_page_token: null,
        },
      }
      const { call, lotCalls } = scripted([reread, LOT_PAGE], [EMPTY_BATCH], [], {
        recordReplies: [
          { ok: true, id: kept, revision: '2' },
          { ok: true, id: removed, revision: '2' },
        ],
        lotReplies: [STALE],
        notes: { [second.versionId]: second.note },
      })

      await syntheticLeadTurn(call, leadInput([PHOTO, second]), cwd, [])

      assert.deepEqual(lotCalls[0].observation_ids, [kept, removed])
      assert.deepEqual(lotCalls[1].observation_ids, [kept])
    })
  })

  test('a carried identity refused for a removed photo is published from the photo kept, in the same turn', async () => {
    await withCwd(async (cwd) => {
      const second: Photo = {
        evidenceId: randomUUID(),
        versionId: randomUUID(),
        note: 'LED 0603 red',
      }
      const [kept, removed] = [randomUUID(), randomUUID()]
      // After the removal the lot keeps only the surviving photo's observation.
      const survived = page('5', [
        { kind: 'lot', lot_id: lotId, observation_set_version: '2', observation_ids: [kept] },
      ])
      const {
        call: scripts,
        proposals,
        server,
      } = scripted(
        [],
        [EMPTY_BATCH],
        [TOOL_FAILED, { ok: false, error: 'media_evidence_removed' }],
        {
          recordReplies: [
            { ok: true, id: kept, revision: '2' },
            { ok: true, id: removed, revision: '2' },
          ],
          notes: { [second.versionId]: second.note },
        },
      )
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
      await expect(syntheticLeadTurn(call, leadInput([PHOTO, second]), cwd, [])).rejects.toThrow(
        /synthetic_identity_refused/,
      )

      // The retry is refused as Review removes the photo, and is planned again in the same turn.
      await syntheticLeadTurn(call, leadInput([PHOTO, second]), cwd, [])

      assert.strictEqual(proposals.length, 1)
      const cited = (proposals[0].markings as { observation_id: string }[]).map(
        (marking) => marking.observation_id,
      )
      assert.deepEqual(cited, [kept])
    })
  })

  test('a /6 identity is stated again when a removed photo changes what it cites', async () => {
    await withCwd(async (cwd) => {
      const second: Photo = { evidenceId: randomUUID(), versionId: randomUUID(), note: PHOTO.note }
      const [kept, removed] = [randomUUID(), randomUUID()]
      // The removal hides one observation but leaves the set version as it was.
      const afterRemoval: Reply = {
        ok: true,
        batch: {
          revision: '6',
          lots: [{ id: lotId, observation_set_version: '1', observation_ids: [kept] }],
        },
      }
      const { call, proposals } = scripted(
        [batchView('1'), batchView('1'), batchView('1'), afterRemoval, afterRemoval],
        [batchView(), batchView()],
        [{ ok: true }, TOOL_FAILED],
        {
          recordReplies: [
            { ok: true, id: kept, revision: '2' },
            { ok: true, id: removed, revision: '2' },
          ],
          notes: { [second.versionId]: second.note },
        },
      )
      await expect(syntheticLeadTurn(call, leadInput([PHOTO, second], 6), cwd, [])).rejects.toThrow(
        /synthetic_estimate_refused/,
      )

      await syntheticLeadTurn(call, leadInput([PHOTO, second], 6), cwd, [])

      assert.strictEqual(proposals.length, 3)
      assert.strictEqual('quantity' in proposals[1], false)
      assert.strictEqual('quantity' in proposals[2], true)
    })
  })

  test('an identity is stated again on a set an uncitable reading extended', async () => {
    await withCwd(async (cwd) => {
      const delivered = { evidenceId: randomUUID(), versionId: randomUUID() }
      const [sealedReading, deliveredReading] = [randomUUID(), randomUUID()]
      const extended = page('5', [{ kind: 'lot', lot_id: lotId, observation_set_version: '2' }])
      const { call, proposals } = scripted([LOT_PAGE, LOT_PAGE, extended], [EMPTY_BATCH], [], {
        recordReplies: [
          { ok: true, id: sealedReading, revision: '2' },
          { ok: true, id: deliveredReading, revision: '2' },
        ],
      })
      await syntheticLeadTurn(call, leadInput([PHOTO]), cwd, [])

      // The delivered photo's note was not sealed, but its reading joins the lot and moves the set.
      await syntheticLeadTurn(call, leadInput([PHOTO]), cwd, [deliveredNotice(delivered)])

      assert.strictEqual(proposals.length, 2)
      assert.deepEqual(citedIn(proposals[1]), [sealedReading])
      const set = (
        proposals[1].relies_on as { sources: { kind: string; version?: string }[] }
      ).sources.find((source) => source.kind === 'observation_set')
      assert.strictEqual(set?.version, '2')
    })
  })

  test('an override is acknowledged and nothing is published for it', async () => {
    const item = (change: object) => ({
      id: randomUUID(),
      seq: '1',
      kind: 'revision',
      payload: { changes: [change] },
    })
    const publishedAfter = async (change: (proposalId: string) => object) => {
      let proposals: unknown[] = []
      await withCwd(async (cwd) => {
        const proposalId = randomUUID()
        const scripts = scripted(
          [LOT_PAGE, EMPTY_BATCH, LOT_PAGE, LOT_PAGE, LOT_PAGE],
          [EMPTY_BATCH],
          [{ ok: true, id: proposalId }],
        )
        await syntheticLeadTurn(scripts.call, leadInput(), cwd, [])
        assert.strictEqual(scripts.proposals.length, 1)
        await syntheticLeadTurn(scripts.call, leadInput(), cwd, [item(change(proposalId))])
        proposals = scripts.proposals
      })
      return proposals.length - 1
    }
    const override = (proposalId: string) => ({
      kind: 'override',
      lot_id: lotId,
      field: 'mpn',
      proposal_id: proposalId,
      agent_value: '1N4148',
      operator_value: '1N914',
      via: 'edit',
      pair: 'a'.repeat(64),
    })
    assert.strictEqual(await publishedAfter(override), 0)
    // The control: the same proposal named as stale is published again.
    const stale = (proposalId: string) => ({
      kind: 'proposal',
      proposal_id: proposalId,
      state: 'stale',
    })
    assert.strictEqual(await publishedAfter(stale), 1)
  })

  test('a reading only suggested for a settled lot states its identity again no more', async () => {
    await withCwd(async (cwd) => {
      const later = { evidenceId: randomUUID(), versionId: randomUUID() }
      const { call, proposals } = scripted([LOT_PAGE, LOT_PAGE, LOT_PAGE], [EMPTY_BATCH], [], {
        // Review edited the lot, so the later reading is only suggested for it.
        lotReplies: [
          { ok: true, id: lotId, revision: '3' },
          { ok: true, id: lotId, revision: '4', suggested: true },
        ],
        labels: { [later.versionId]: `Photo 2: ${PHOTO.note}` },
      })
      await syntheticLeadTurn(call, leadInput(), cwd, [])

      await syntheticLeadTurn(call, leadInput(), cwd, [deliveredNotice(later)])

      assert.strictEqual(proposals.length, 1)
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })
})
