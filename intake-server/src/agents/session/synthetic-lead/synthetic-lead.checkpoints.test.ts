import { useSystemClock } from '#test/support/clocks.ts'
// The synthetic lead's turns over a saved checkpoint.
import { assert, expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { syntheticLeadTurn } from './synthetic-lead.ts'
import {
  EMPTY_BATCH,
  LOT_PAGE,
  PHOTO,
  TOOL_FAILED,
  leadInput,
  lotId,
  noteIdOf,
  page,
  removalNotice,
  saved,
  scripted,
  viewing,
  withCwd,
} from '#test/support/synthetic-lead-world.ts'

useSystemClock()

describe('synthetic-lead.checkpoints', () => {
  test('an unreadable checkpoint fails the turn instead of starting afresh', async () => {
    await withCwd(async (cwd) => {
      const { call, tools } = scripted([LOT_PAGE])
      await syntheticLeadTurn(call, leadInput(), cwd, [])
      await writeFile(join(cwd, 'synthetic-lead.json'), '{"revision":')
      const before = tools.length

      await expect(syntheticLeadTurn(call, leadInput(), cwd, [])).rejects.toThrow(SyntaxError)

      assert.strictEqual(tools.length, before)
    })
  })

  test('an identity is stated again when its note changes but its set does not', async () => {
    await withCwd(async (cwd) => {
      const notes = { [PHOTO.versionId]: PHOTO.note }
      const { call, proposals, facts, server } = scripted(
        [LOT_PAGE, LOT_PAGE, LOT_PAGE],
        [EMPTY_BATCH],
        [],
        { factsReplies: [TOOL_FAILED], notes },
      )
      await expect(syntheticLeadTurn(call, leadInput(), cwd, [])).rejects.toThrow(
        /synthetic_estimate_refused/,
      )
      // A reading that carries no note text is still vouched for by the corrected note; only the
      // identity's note source has changed.
      const path = join(cwd, 'synthetic-lead.json')
      const checkpoint = JSON.parse(await readFile(path, 'utf8')) as {
        observations: Record<string, { readFrom?: string } | null>
      }
      Object.values(checkpoint.observations).forEach((observation) => delete observation?.readFrom)
      await writeFile(path, JSON.stringify(checkpoint))
      const corrected = { ...PHOTO, note: `${PHOTO.note} ` }
      server.notes.set(PHOTO.evidenceId, corrected.note)

      await syntheticLeadTurn(call, leadInput([corrected]), cwd, [])

      assert.strictEqual(proposals.length, 2)
      assert.deepEqual(
        [proposals[1], facts[0]].map((each) => (each.sources as { note_id: string }[])[0].note_id),
        [noteIdOf(corrected), noteIdOf(corrected)],
      )
    })
  })

  test('a retired lot keeps nothing held for it in the checkpoint', async () => {
    await withCwd(async (cwd) => {
      let retired = false
      const identityId = randomUUID()
      const { call: scripts, server } = scripted([], [EMPTY_BATCH], [{ ok: true, id: identityId }])
      const call = viewing(scripts, server, () =>
        page('3', [{ kind: 'lot', lot_id: lotId, observation_set_version: '1', retired }]),
      )
      await syntheticLeadTurn(call, leadInput(), cwd, [])
      const held = async () => {
        const memory = (await saved(cwd)) as unknown as Record<string, Record<string, string>>
        return ['estimateSent', 'selectedFrom', 'proposalLots'].filter((field) =>
          Object.entries(memory[field]).some(([key, value]) => key === lotId || value === lotId),
        )
      }
      assert.deepEqual(await held(), ['estimateSent', 'selectedFrom', 'proposalLots'])

      retired = true
      await syntheticLeadTurn(call, leadInput(), cwd, [
        removalNotice(PHOTO.evidenceId, [identityId]),
      ])

      assert.deepEqual(await held(), [])
    })
  })
})
