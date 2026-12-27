import { assert, describe, test } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import type { TestHooks } from '@invimport/test-kit'
import { FAKE_READER_TOKEN, FAKE_WRITER_TOKEN } from '#test/fixtures/inventree-1.5.0-tokens.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { devMock } from '#test/support/dev-mock.ts'
import { newestDispatch, readRun } from '#test/support/manual-dispatch.ts'
import { applyDispatched, sendFiles } from '#test/support/record-files-pass.ts'
import { confirmImages, crops, seedOriginal } from '#test/support/stage-images.ts'
import { selectDatasheet, settle } from '#test/support/stage-preparation.ts'
import { appApi, type AppApi } from './app-api.ts'
import { openBatch } from './batch.ts'
import { inventreeUser, token } from './inventree-user.ts'
import { qualificationReport } from './report.ts'
import { existingPartRound, newPartRound, type RoundTools } from './rounds.ts'

useSystemClock()

describe('rounds', () => {
  /** The qualification's rounds against the app and the mock, whose runner works in this process. */
  async function tools(t: TestHooks): Promise<RoundTools> {
    const { fixture } = await devMock(t)
    const real = await appApi(fixture.config.origin)
    const app: AppApi = {
      ...real,
      async send(path, body, method) {
        // This fixture serves no agent routes, and starts no sessions to pause.
        if (path.endsWith('/agents/pause')) {
          return undefined as never
        }
        if (path.endsWith('/preparations')) {
          await settle(fixture)
        }
        return real.send(path, body, method)
      },
    }
    const user = (value: string) =>
      inventreeUser(token(value), (url, init) => {
        const { pathname, search } = new URL(String(url))
        return fetch(`${fixture.fake.origin}${pathname}${search}`, init)
      })
    return {
      app,
      report: qualificationReport(() => undefined),
      users: { writer: user(FAKE_WRITER_TOKEN), reader: user(FAKE_READER_TOKEN) },
      records: {
        category: '81',
        template: '201',
        supplier: '602',
        location: '43',
        otherMaker: '601',
        otherSupplier: '603',
      },
      stamp: 'one',
      files: {
        async images(batchId, lotId, partImage) {
          const [first, second] = await crops(fixture, batchId, lotId, 2)
          await confirmImages(fixture, batchId, lotId, partImage ? first! : null, [second!])
        },
        async datasheet(batchId, lotId) {
          const pdf = await seedOriginal(fixture, batchId, 'application/pdf')
          await selectDatasheet(fixture, batchId, lotId, pdf)
        },
      },
      async finish(runId) {
        await applyDispatched(fixture, await newestDispatch(fixture, runId))
        await sendFiles(fixture)
        return readRun(fixture, runId)
      },
    }
  }

  test('both rounds pass every check against the mock', async (t) => {
    const given = await tools(t)
    const part = await newPartRound(given)
    await existingPartRound(given, part)
    const wrong = given.report.findings().filter(({ outcome }) => outcome !== 'passed')
    assert.deepEqual(wrong, [])
    assert.isAbove(given.report.findings().length, 40)
  })

  test('an edit that lands first has the app refuse the next, which is sent again', async (t) => {
    const { app } = await tools(t)
    let overtaken = false
    const raced: AppApi = {
      ...app,
      async send(path, body, method) {
        if (path.endsWith('/edits') && !overtaken) {
          overtaken = true
          await app.send(path, body)
        }
        return app.send(path, body, method)
      },
    }
    const { id, lotIds } = await openBatch(raced, { title: 'Raced', location: '43' })
    assert.strictEqual(lotIds.length, 1)
    // The one that landed first, and the one sent again.
    assert.strictEqual((await app.get<CaptureSnapshotDto>(`/batches/${id}`)).parts.length, 2)
  })
})
