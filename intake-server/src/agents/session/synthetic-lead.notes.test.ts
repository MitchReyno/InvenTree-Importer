import { useSystemClock } from '#test/support/clocks.ts'
// The synthetic lead's sealed and fallback notes, and which readings they let it cite.
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { createHash, randomUUID } from 'node:crypto'
import { sha256Hex } from '@invimport/test-kit'
import { syntheticLeadTurn } from '#/agents/session/synthetic-lead.ts'
import {
  EMPTY_BATCH,
  FETCHED,
  LOT_PAGE,
  PHOTO,
  type Photo,
  type Reply,
  TOOL_FAILED,
  batchView,
  citedIn,
  deliveredNotice,
  leadInput,
  lotId,
  noteIdOf,
  page,
  pinned,
  saved,
  scripted,
  withCwd,
} from '#test/support/synthetic-lead-world.ts'

useSystemClock()

describe('synthetic-lead.notes', () => {
  test('a reading whose note was edited before a replacement attempt is not cited', async () => {
    await withCwd(async (cwd) => {
      const { call, proposals } = scripted(
        [LOT_PAGE, LOT_PAGE, LOT_PAGE],
        [EMPTY_BATCH],
        [TOOL_FAILED],
      )
      await expect(syntheticLeadTurn(call, leadInput(), cwd, [])).rejects.toThrow(
        /synthetic_identity_refused/,
      )

      // The replacement attempt seals the corrected note.
      await syntheticLeadTurn(call, leadInput([{ ...PHOTO, note: 'LED 0603 green ×5' }]), cwd, [])

      assert.strictEqual(proposals.length, 0)
      assert.deepEqual((await saved(cwd)).pending, [])
    })
  })

  test('an identity relies on the sealed note of every photo it cites', async () => {
    await withCwd(async (cwd) => {
      const second: Photo = {
        evidenceId: randomUUID(),
        versionId: randomUUID(),
        note: 'LED 0603 red',
      }
      const other: Photo = {
        evidenceId: randomUUID(),
        versionId: randomUUID(),
        note: 'Crystal 16 MHz',
      }
      const otherLot = randomUUID()
      const both = page('5', [
        { kind: 'lot', lot_id: otherLot, observation_set_version: '1' },
        { kind: 'lot', lot_id: lotId, observation_set_version: '1' },
      ])
      const { call, proposals } = scripted([both], [EMPTY_BATCH], [], {
        lotReplies: [{ ok: true, id: otherLot, revision: '3' }],
        notes: { [second.versionId]: second.note, [other.versionId]: other.note },
      })

      await syntheticLeadTurn(call, leadInput([other, PHOTO, second]), cwd, [])

      const expected = [PHOTO, second]
        .map((photo) => ({
          kind: 'note',
          note_id: noteIdOf(photo),
          text_sha256: createHash('sha256').update(photo.note).digest('hex'),
        }))
        .sort((a, b) => a.note_id.localeCompare(b.note_id))
      const notesOf = (sources: { kind: string; note_id: string }[]) =>
        sources
          .filter((source) => source.kind === 'note')
          .sort((a, b) => a.note_id.localeCompare(b.note_id))
      const identity = proposals.find((proposal) =>
        String(proposal.summary).includes('led 0603 red'),
      )!
      assert.deepEqual(notesOf(identity.sources as never), expected)
      assert.deepEqual(notesOf((identity.relies_on as { sources: never }).sources), expected)
    })
  })

  test('a sealed note with surrounding whitespace still vouches for its trimmed reading', async () => {
    await withCwd(async (cwd) => {
      const padded = { ...PHOTO, note: `  ${PHOTO.note}\n` }
      // The server stores the note as written and fetch_evidence serves it trimmed.
      const { call, proposals } = scripted([LOT_PAGE], [EMPTY_BATCH], [], {
        notes: { [PHOTO.versionId]: padded.note },
      })

      await syntheticLeadTurn(call, leadInput([padded]), cwd, [])

      assert.strictEqual(proposals.length, 1)
    })
  })

  test('a lot formed under no sealed note still fails the turn when the batch lacks it', async () => {
    await withCwd(async (cwd) => {
      // The fetched photo still reads as the default label.
      const { call } = scripted([EMPTY_BATCH])

      await expect(
        syntheticLeadTurn(call, leadInput([{ ...PHOTO, note: '' }]), cwd, []),
      ).rejects.toThrow(/synthetic_lot_version_unread/)
    })
  })

  for (const error of ['tool_failed', 'outcome_uncertain']) {
    test(`a /6 note unread at publication (${error}) keeps the lot for a replacement`, async () => {
      await withCwd(async (cwd) => {
        const { call, proposals } = scripted(
          [batchView('1'), batchView('1'), batchView('1'), batchView('1')],
          [batchView(), batchView()],
          [],
          { fetchReplies: [FETCHED, FETCHED, { ok: false, error }] },
        )
        await expect(syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])).rejects.toThrow(
          /synthetic_note_unread/,
        )
        assert.deepEqual((await saved(cwd)).pending, [lotId])

        await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

        assert.strictEqual(proposals.length, 2)
        assert.strictEqual('quantity' in proposals[1], true)
      })
    })
  }

  test('a /7 reading from a photo with no sealed note is not cited once its note changes', async () => {
    await withCwd(async (cwd) => {
      const delivered: Photo = {
        evidenceId: randomUUID(),
        versionId: randomUUID(),
        note: PHOTO.note,
      }
      const [sealedReading, deliveredReading] = [randomUUID(), randomUUID()]
      const notes: Record<string, string> = {}
      const { call: scripts, proposals } = scripted([LOT_PAGE], [EMPTY_BATCH], [], {
        recordReplies: [
          { ok: true, id: sealedReading, revision: '2' },
          { ok: true, id: deliveredReading, revision: '2' },
        ],
        notes,
      })
      // Review corrects the delivered photo's note once it is recorded.
      const call: typeof scripts = async (tool, args) => {
        const reply = await scripts(tool, args)
        if (tool === 'record_observation' && args.evidence_version_id === delivered.versionId) {
          notes[delivered.versionId] = 'LED 0603 red ×9'
        }
        return reply
      }
      const notice = {
        id: randomUUID(),
        seq: '1',
        kind: 'evidence',
        payload: { evidence_id: delivered.evidenceId, version_id: delivered.versionId },
      }

      await syntheticLeadTurn(call, leadInput([PHOTO]), cwd, [notice])

      const cited = (proposals[0].markings as { observation_id: string }[]).map(
        (marking) => marking.observation_id,
      )
      assert.deepEqual(cited, [sealedReading])
    })
  })

  test('a label-only lot cites a sealed note whose photo is still there', async () => {
    await withCwd(async (cwd) => {
      // Ids that sort the removed photo first, so its note is the batch's first.
      const removed: Photo = {
        evidenceId: '00000000-0000-4000-8000-000000000001',
        versionId: '00000000-0000-4000-8000-000000000002',
        note: 'Resistor 10k',
      }
      const kept: Photo = {
        evidenceId: 'ffffffff-ffff-4fff-bfff-fffffffffff1',
        versionId: 'ffffffff-ffff-4fff-bfff-fffffffffff2',
        note: 'Diode 1N4148',
      }
      const labelled: Photo = { evidenceId: randomUUID(), versionId: randomUUID(), note: '' }
      const otherLot = randomUUID()
      const both = page('5', [
        { kind: 'lot', lot_id: lotId, observation_set_version: '1' },
        { kind: 'lot', lot_id: otherLot, observation_set_version: '1' },
      ])
      const { call: scripts, proposals } = scripted([both], [EMPTY_BATCH], [], {
        lotReplies: [
          { ok: true, id: lotId, revision: '3' },
          { ok: true, id: otherLot, revision: '3' },
        ],
        notes: { [kept.versionId]: kept.note },
        labels: { [labelled.versionId]: 'Photo 3: Crystal 16 MHz' },
      })
      // Review has removed the first photo, whose note the batch cites first.
      const call: typeof scripts = async (tool, args) =>
        tool === 'fetch_evidence' && args.version_id === removed.versionId
          ? { ok: false, error: 'media_evidence_removed' }
          : scripts(tool, args)

      await syntheticLeadTurn(call, leadInput([removed, kept, labelled]), cwd, [])

      const crystal = proposals.find((proposal) => String(proposal.summary).includes('crystal'))!
      const notes = (crystal.sources as { note_id: string }[]).map((source) => source.note_id)
      assert.deepEqual(notes, [noteIdOf(kept)])
    })
  })

  test('a label-only lot passes over a sealed note Review has changed since', async () => {
    await withCwd(async (cwd) => {
      const edited = pinned('0', 'Diode 1N4148')
      const kept = pinned('f', 'Diode 1N4148')
      const labelled = pinned('8', '')
      const crystalLot = randomUUID()
      const both = page('5', [
        { kind: 'lot', lot_id: lotId, observation_set_version: '1' },
        { kind: 'lot', lot_id: crystalLot, observation_set_version: '1' },
      ])
      const { call: scripts, proposals } = scripted([both], [EMPTY_BATCH], [], {
        lotReplies: [
          { ok: true, id: lotId, revision: '3' },
          { ok: true, id: crystalLot, revision: '3' },
        ],
        notes: { [edited.versionId]: edited.note, [kept.versionId]: kept.note },
        labels: { [labelled.versionId]: 'Photo 2: Crystal 16 MHz' },
      })
      // After its photo is read, the first note is corrected.
      let reads = 0
      const call: typeof scripts = async (tool, args) => {
        if (tool === 'fetch_evidence' && args.version_id === edited.versionId && reads++ > 0) {
          return { ...(await scripts(tool, args)), evidence_note: 'Diode 1N4007' }
        }
        return scripts(tool, args)
      }

      await syntheticLeadTurn(call, leadInput([edited, kept, labelled]), cwd, [])

      const crystal = proposals.find((proposal) => String(proposal.summary).includes('crystal'))!
      const notes = (crystal.sources as { note_id: string }[]).map((source) => source.note_id)
      assert.deepEqual(notes, [noteIdOf(kept)])
    })
  })

  test('a /6 estimate is not sent on a fallback note corrected after the identity', async () => {
    await withCwd(async (cwd) => {
      const first = pinned('0', 'Diode 1N4148')
      const last = pinned('f', 'Diode 1N4148')
      const labelled = pinned('8', '')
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
      const { call: scripts, proposals } = scripted(
        [batchView(), both, both, both, both],
        [batchView()],
        [],
        {
          lotReplies: [
            { ok: true, id: lotId, revision: '3' },
            { ok: true, id: crystalLot, revision: '3' },
          ],
          notes: { [first.versionId]: first.note, [last.versionId]: last.note },
          labels: { [labelled.versionId]: 'Photo 2: Crystal 16 MHz ×3' },
        },
      )
      // The first note, the crystal lot's fallback, is corrected as its identity is accepted.
      let corrected = false
      const call: typeof scripts = async (tool, args) => {
        if (tool === 'fetch_evidence' && args.version_id === first.versionId && corrected) {
          return { ...(await scripts(tool, args)), evidence_note: 'Diode 1N4007' }
        }
        const reply = await scripts(tool, args)
        if (
          tool === 'propose' &&
          String((args.proposal as { summary: string }).summary).includes('crystal')
        ) {
          corrected = true
        }
        return reply
      }

      await syntheticLeadTurn(call, leadInput([first, last, labelled], 6), cwd, [])

      const estimate = proposals.find((proposal) => 'quantity' in proposal)!
      const notes = (estimate.sources as { note_id: string }[]).map((source) => source.note_id)
      assert.deepEqual(notes, [noteIdOf(last)])
    })
  })

  test('each label-only lot checks its fallback note when it publishes', async () => {
    await withCwd(async (cwd) => {
      const first = pinned('0', 'Diode 1N4148')
      const last = pinned('f', 'Diode 1N4148')
      const crystal = pinned('8', '')
      const resistor = pinned('9', '')
      const [crystalLot, resistorLot] = [randomUUID(), randomUUID()]
      const lots = page('5', [
        { kind: 'lot', lot_id: lotId, observation_set_version: '1' },
        { kind: 'lot', lot_id: crystalLot, observation_set_version: '1' },
        { kind: 'lot', lot_id: resistorLot, observation_set_version: '1' },
      ])
      const { call: scripts, proposals } = scripted([lots], [EMPTY_BATCH], [], {
        lotReplies: [
          { ok: true, id: lotId, revision: '3' },
          { ok: true, id: crystalLot, revision: '3' },
          { ok: true, id: resistorLot, revision: '3' },
        ],
        notes: { [first.versionId]: first.note, [last.versionId]: last.note },
        labels: {
          [crystal.versionId]: 'Photo 3: Crystal 16 MHz',
          [resistor.versionId]: 'Photo 4: Resistor 10k',
        },
      })
      // The first note is corrected once the crystal lot's identity cites it.
      let corrected = false
      const call: typeof scripts = async (tool, args) => {
        if (tool === 'fetch_evidence' && args.version_id === first.versionId && corrected) {
          return { ...(await scripts(tool, args)), evidence_note: 'Diode 1N4007' }
        }
        const reply = await scripts(tool, args)
        const summary = String((args.proposal as { summary?: string } | undefined)?.summary)
        corrected ||= tool === 'propose' && summary.includes('crystal')
        return reply
      }

      await syntheticLeadTurn(call, leadInput([first, last, crystal, resistor]), cwd, [])

      const notesOf = (marking: string) =>
        (
          proposals.find((proposal) => String(proposal.summary).includes(marking))!.sources as {
            note_id: string
          }[]
        ).map((source) => source.note_id)
      assert.deepEqual(notesOf('crystal'), [noteIdOf(first)])
      assert.deepEqual(notesOf('resistor'), [noteIdOf(last)])
    })
  })

  test('a /7 reading is not cited once the brief lists its note as replaced', async () => {
    await withCwd(async (cwd) => {
      const first = pinned('0', PHOTO.note)
      const second = pinned('f', PHOTO.note)
      const [replaced, kept] = [randomUUID(), randomUUID()]
      const read = page('5', [
        { kind: 'lot', lot_id: lotId, observation_set_version: '1' },
        {
          kind: 'note',
          note_id: randomUUID(),
          evidence_id: first.evidenceId,
          text_sha256: 'b'.repeat(64),
        },
      ])
      const { call, proposals } = scripted([read], [EMPTY_BATCH], [], {
        recordReplies: [
          { ok: true, id: replaced, revision: '2' },
          { ok: true, id: kept, revision: '2' },
        ],
        notes: { [first.versionId]: first.note, [second.versionId]: second.note },
      })

      await syntheticLeadTurn(call, leadInput([first, second]), cwd, [])

      const cited = (proposals[0].markings as { observation_id: string }[]).map(
        (marking) => marking.observation_id,
      )
      assert.deepEqual(cited, [kept])
    })
  })

  test('a photo whose note was cleared to blank is read from its label and identified', async () => {
    await withCwd(async (cwd) => {
      const noted = pinned('0', 'Diode 1N4148')
      const blank = pinned('8', '   ')
      const crystalLot = randomUUID()
      const both = page('5', [
        { kind: 'lot', lot_id: lotId, observation_set_version: '1' },
        { kind: 'lot', lot_id: crystalLot, observation_set_version: '1' },
      ])
      const { call, proposals } = scripted([both], [EMPTY_BATCH], [], {
        lotReplies: [
          { ok: true, id: lotId, revision: '3' },
          { ok: true, id: crystalLot, revision: '3' },
        ],
        notes: { [noted.versionId]: noted.note },
        labels: { [blank.versionId]: 'Photo 2: Crystal 16 MHz' },
      })

      await syntheticLeadTurn(call, leadInput([noted, blank]), cwd, [])

      const crystal = proposals.find((proposal) => String(proposal.summary).includes('crystal'))!
      const notes = (crystal.sources as { note_id: string }[]).map((source) => source.note_id)
      assert.deepEqual(notes, [noteIdOf(noted)])
    })
  })

  test('a /7 fallback passes over a note saved again with the same text', async () => {
    await withCwd(async (cwd) => {
      const resaved = pinned('0', 'Diode 1N4148')
      const kept = pinned('f', 'Diode 1N4148')
      const labelled = pinned('8', '')
      const crystalLot = randomUUID()
      // Saving the same text again gave the first photo's note a new id.
      const read = page('5', [
        { kind: 'lot', lot_id: lotId, observation_set_version: '1' },
        { kind: 'lot', lot_id: crystalLot, observation_set_version: '1' },
        {
          kind: 'note',
          note_id: randomUUID(),
          evidence_id: resaved.evidenceId,
          text_sha256: sha256Hex(resaved.note),
        },
      ])
      const { call, proposals } = scripted([read], [EMPTY_BATCH], [], {
        lotReplies: [
          { ok: true, id: lotId, revision: '3' },
          { ok: true, id: crystalLot, revision: '3' },
        ],
        notes: { [resaved.versionId]: resaved.note, [kept.versionId]: kept.note },
        labels: { [labelled.versionId]: 'Photo 2: Crystal 16 MHz' },
      })

      await syntheticLeadTurn(call, leadInput([resaved, kept, labelled]), cwd, [])

      const crystal = proposals.find((proposal) => String(proposal.summary).includes('crystal'))!
      const notes = (crystal.sources as { note_id: string }[]).map((source) => source.note_id)
      assert.deepEqual(notes, [noteIdOf(kept)])
    })
  })

  test('a /7 reading is not cited once its note is cleared before publication', async () => {
    await withCwd(async (cwd) => {
      const cleared = pinned('0', PHOTO.note)
      const kept = pinned('f', PHOTO.note)
      const [clearedReading, keptReading] = [randomUUID(), randomUUID()]
      // The brief lists no note for the first photo once its note is cleared.
      const read: Reply = {
        exact: true,
        ok: true,
        brief: {
          revision: '5',
          entries: [
            {
              kind: 'lot',
              lot_id: lotId,
              observation_set_version: '1',
              observation_ids: [clearedReading, keptReading],
            },
            { kind: 'observation', observation: { id: clearedReading, revision: '2' } },
            { kind: 'observation', observation: { id: keptReading, revision: '2' } },
            {
              kind: 'note',
              note_id: noteIdOf(kept),
              evidence_id: kept.evidenceId,
              text_sha256: sha256Hex(kept.note),
            },
          ],
          next_page_token: null,
        },
      }
      const { call, proposals } = scripted([read], [EMPTY_BATCH], [], {
        recordReplies: [
          { ok: true, id: clearedReading, revision: '2' },
          { ok: true, id: keptReading, revision: '2' },
        ],
        notes: { [cleared.versionId]: cleared.note, [kept.versionId]: kept.note },
      })

      await syntheticLeadTurn(call, leadInput([cleared, kept]), cwd, [])

      const cited = (proposals[0].markings as { observation_id: string }[]).map(
        (marking) => marking.observation_id,
      )
      assert.deepEqual(cited, [keptReading])
    })
  })

  test('a reading from the note of a photo delivered after sealing is not cited', async () => {
    await withCwd(async (cwd) => {
      const delivered = { evidenceId: randomUUID(), versionId: randomUUID() }
      const [sealedReading, deliveredReading] = [randomUUID(), randomUUID()]
      const { call, proposals } = scripted([LOT_PAGE], [EMPTY_BATCH], [], {
        recordReplies: [
          { ok: true, id: sealedReading, revision: '2' },
          { ok: true, id: deliveredReading, revision: '2' },
        ],
      })

      await syntheticLeadTurn(call, leadInput([PHOTO]), cwd, [deliveredNotice(delivered)])

      assert.deepEqual(citedIn(proposals[0]), [sealedReading])
    })
  })

  test('a reading from the label of a photo delivered after sealing is still cited', async () => {
    await withCwd(async (cwd) => {
      const delivered = { evidenceId: randomUUID(), versionId: randomUUID() }
      const [sealedReading, deliveredReading] = [randomUUID(), randomUUID()]
      const { call, proposals } = scripted([LOT_PAGE], [EMPTY_BATCH], [], {
        recordReplies: [
          { ok: true, id: sealedReading, revision: '2' },
          { ok: true, id: deliveredReading, revision: '2' },
        ],
        labels: { [delivered.versionId]: `Photo 2: ${PHOTO.note}` },
      })

      await syntheticLeadTurn(call, leadInput([PHOTO]), cwd, [deliveredNotice(delivered)])

      assert.deepEqual(citedIn(proposals[0]).sort(), [sealedReading, deliveredReading].sort())
    })
  })
})
