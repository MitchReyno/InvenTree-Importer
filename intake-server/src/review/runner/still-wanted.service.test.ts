import { assert, describe, expect, test } from 'vitest'
import { testId } from '@invimport/contracts/testing'
import { requestFiles } from '#/execution/record-files/record-file-requests.service.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { RUN } from '#test/support/fake-executor.ts'
import { dispatchRow, fakeManualRun } from '#test/support/fake-manual-run.ts'
import { recordFilesRound, sendRoundFiles } from '#test/support/record-files-round.ts'
import { requireStillWanted } from './still-wanted.service.ts'

useSystemClock()

describe('still-wanted.service', () => {
  test('an apply goes on only while its own dispatch is running', async () => {
    for (const state of ['running', 'queued', 'interrupted', 'finished'] as const) {
      const dispatch = dispatchRow({ state })
      const { pool } = fakeManualRun({ dispatches: [dispatch] })
      const asked = requireStillWanted(pool, RUN.runId, { dispatchId: dispatch.id as string })

      if (state === 'running') {
        await asked
      } else {
        await expect(asked, state).rejects.toThrow('apply_superseded')
      }
    }
  })

  test('files are sent only while their own request is being sent', async () => {
    const round = await recordFilesRound()
    const asked: string[] = []
    const start = async (): Promise<never> => {
      const [request] = round.requests()
      const requestId = request!.id as string
      await requireStillWanted(round.pool, RUN.runId, { requestId })
      asked.push(requestId)
      await expect(
        requireStillWanted(round.pool, RUN.runId, { requestId: testId('9', 99) }),
      ).rejects.toThrow('apply_superseded')
      throw new Error('no child')
    }

    await sendRoundFiles(round, { start })

    assert.lengthOf(asked, 1)
    await expect(
      requireStillWanted(round.pool, RUN.runId, { requestId: asked[0] }),
      'once it has ended',
    ).rejects.toThrow('apply_superseded')
  })

  test('files no runner has taken up are not sent', async () => {
    const { client, pool } = await recordFilesRound()
    const requestId = await requestFiles(client, RUN.runId, RUN.actorId, 1n)

    await expect(requireStillWanted(pool, RUN.runId, { requestId })).rejects.toThrow(
      'apply_superseded',
    )
  })

  test('a child started without a runner is always wanted', async () => {
    const { pool, queries } = fakeManualRun({ dispatches: [] })
    await requireStillWanted(pool, RUN.runId, {})
    assert.isEmpty(queries)
  })
})
