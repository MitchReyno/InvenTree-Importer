import { useSystemClock } from '#test/support/clocks.ts'
// The synthetic lead's turns over a saved checkpoint, including one an earlier release wrote.
import { assert } from '@invimport/test-kit/assert'
import { expect, test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { syntheticLeadTurn } from '#/agents/session/synthetic-lead.ts'
import {
  EMPTY_BATCH,
  LOT_PAGE,
  PHOTO,
  TOOL_FAILED,
  batchView,
  citedIn,
  deliveredNotice,
  leadInput,
  legacyNotice,
  lotId,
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

  test('a checkpoint from before readings kept their note restates a pending /6 identity once', async () => {
    await withCwd(async (cwd) => {
      const { call, proposals } = scripted(
        [batchView('1'), batchView('1'), batchView('1'), batchView('1'), batchView('1')],
        [batchView(), batchView()],
        [{ ok: true }, TOOL_FAILED],
      )
      await expect(syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])).rejects.toThrow(
        /synthetic_estimate_refused/,
      )
      // Rewritten as the previous release wrote it: identities keyed by lot and set version only,
      // and no note text on readings.
      const path = join(cwd, 'synthetic-lead.json')
      const legacy = JSON.parse(await readFile(path, 'utf8')) as {
        identityPublished: string[]
        itemTexts?: unknown
        observations: Record<string, { readFrom?: string } | null>
      }
      legacy.identityPublished = [`${lotId}@1`]
      delete legacy.itemTexts
      Object.values(legacy.observations).forEach((observation) => delete observation?.readFrom)
      await writeFile(path, JSON.stringify(legacy))

      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])

      // The identity is stated again before the estimate, which a repeat leaves harmless.
      assert.strictEqual(proposals.length, 3)
      assert.strictEqual('quantity' in proposals[1], false)
      assert.strictEqual('quantity' in proposals[2], true)
    })
  })

  test('a /6 identity is stated again when its note changes but its set does not', async () => {
    await withCwd(async (cwd) => {
      const { call, proposals } = scripted(
        [batchView('1'), batchView('1'), batchView('1'), batchView('1'), batchView('1')],
        [batchView(), batchView()],
        [{ ok: true }, TOOL_FAILED],
      )
      await expect(syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])).rejects.toThrow(
        /synthetic_estimate_refused/,
      )
      // A reading from the previous release carries no note text, so the corrected note still
      // vouches for it; only the identity's note source has changed.
      const path = join(cwd, 'synthetic-lead.json')
      const legacy = JSON.parse(await readFile(path, 'utf8')) as {
        observations: Record<string, { readFrom?: string } | null>
      }
      Object.values(legacy.observations).forEach((observation) => delete observation?.readFrom)
      await writeFile(path, JSON.stringify(legacy))

      await syntheticLeadTurn(call, leadInput([{ ...PHOTO, note: 'LED 0603 red ×5 ' }], 6), cwd, [])

      assert.strictEqual(proposals.length, 3)
      assert.strictEqual('quantity' in proposals[1], false)
      assert.strictEqual('quantity' in proposals[2], true)
    })
  })

  test('a reading from a checkpoint that does not say where it was read from is cited as before', async () => {
    await withCwd(async (cwd) => {
      const delivered = { evidenceId: randomUUID(), versionId: randomUUID() }
      const [sealedReading, deliveredReading] = [randomUUID(), randomUUID()]
      const { call, proposals } = scripted(
        [TOOL_FAILED, TOOL_FAILED, TOOL_FAILED, LOT_PAGE, LOT_PAGE],
        [EMPTY_BATCH],
        [],
        {
          recordReplies: [
            { ok: true, id: sealedReading, revision: '2' },
            { ok: true, id: deliveredReading, revision: '2' },
          ],
        },
      )
      const notice = deliveredNotice(delivered)
      await expect(syntheticLeadTurn(call, leadInput([PHOTO]), cwd, [notice])).rejects.toThrow(
        /synthetic_batch_read_failed/,
      )
      // Rewritten as the previous release wrote it, with no reading source.
      const path = join(cwd, 'synthetic-lead.json')
      const legacy = JSON.parse(await readFile(path, 'utf8')) as {
        itemFromNote?: unknown
        observations: Record<string, { fromNote?: boolean } | null>
      }
      delete legacy.itemFromNote
      Object.values(legacy.observations).forEach((observation) => delete observation?.fromNote)
      await writeFile(path, JSON.stringify(legacy))

      await syntheticLeadTurn(call, leadInput([PHOTO]), cwd, [notice])

      assert.deepEqual(citedIn(proposals[0]).sort(), [sealedReading, deliveredReading].sort())
    })
  })

  test('a count the quantity contract refuses, kept by an earlier release, is not stated', async () => {
    await withCwd(async (cwd) => {
      const { call: scripts, proposals, server } = scripted([], [EMPTY_BATCH], [TOOL_FAILED])
      const call = viewing(scripts, server, () => LOT_PAGE)
      await expect(syntheticLeadTurn(call, leadInput(), cwd, [])).rejects.toThrow(
        /synthetic_identity_refused/,
      )
      // The earlier release's checkpoint kept a leading-zero count.
      const memory = (await saved(cwd)) as unknown as {
        observations: Record<string, { quantity?: string }>
      }
      for (const observation of Object.values(memory.observations)) {
        observation.quantity = '05'
      }
      await writeFile(join(cwd, 'synthetic-lead.json'), JSON.stringify(memory))

      await syntheticLeadTurn(call, leadInput(), cwd, [])

      assert.strictEqual(proposals.length, 1)
      assert.strictEqual('quantity' in proposals[0], false)
    })
  })

  test('a retired /6 lot keeps nothing held for it in the checkpoint', async () => {
    await withCwd(async (cwd) => {
      let retired = false
      const { call: scripts, server } = scripted([], [batchView(), batchView()])
      const call = viewing(scripts, server, () => ({
        ok: true,
        batch: {
          revision: '3',
          lots: [
            { id: lotId, observation_set_version: '1', ...(retired ? { retired: true } : {}) },
          ],
        },
      }))
      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [])
      const held = async () => {
        const memory = (await saved(cwd)) as unknown as Record<string, Record<string, string>>
        return ['estimateFrom', 'estimateDue', 'estimatePending', 'selectedFrom', 'proposalLots']
          .flatMap((field) => Object.entries(memory[field] ?? {}))
          .filter(([key, value]) => key === lotId || value === lotId)
      }
      assert.ok((await held()).length > 0)

      retired = true
      await syntheticLeadTurn(call, leadInput([PHOTO], 6), cwd, [legacyNotice()])

      assert.deepEqual(await held(), [])
    })
  })
})
