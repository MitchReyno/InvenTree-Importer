import { useSystemClock } from '#test/support/clocks.ts'
// The synthetic lead's turns over a saved checkpoint.
import { assert, expect, test, describe } from 'vitest'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { syntheticLeadTurn } from './synthetic-lead.ts'
import {
  LOT_PAGE,
  PHOTO,
  TOOL_FAILED,
  batchView,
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
        return ['estimateSent', 'selectedFrom', 'proposalLots']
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
