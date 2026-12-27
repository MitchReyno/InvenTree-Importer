import { assert, describe, test } from 'vitest'
import type { CaptureSnapshotDto } from '@invimport/contracts'
import type { TestHooks } from '@invimport/test-kit'
import { FAKE_READER_TOKEN, FAKE_WRITER_TOKEN } from '#test/fixtures/inventree-1.5.0-tokens.ts'
import { useSystemClock } from '#test/support/clocks.ts'
import { devMock } from '#test/support/dev-mock.ts'
import { newestDispatch } from '#test/support/manual-dispatch.ts'
import { applyDispatched, sendFiles } from '#test/support/record-files-pass.ts'
import { confirmImages, crops, seedOriginal } from '#test/support/stage-images.ts'
import { selectDatasheet, settle } from '#test/support/stage-preparation.ts'
import { appApi, type AppApi } from './app-api.ts'
import { openBatch } from './batch.ts'
import { crashedFiles, versionHold } from './interruptions.ts'
import { inventreeUser, token } from './inventree-user.ts'
import { qualificationReport } from './report.ts'
import { draftedTemplate, existingPartRound, newPartRound, type RoundTools } from './rounds.ts'

useSystemClock()

describe('rounds', () => {
  /** The qualification's rounds against the app and the mock, whose runner works in this process. */
  async function tools(t: TestHooks): Promise<RoundTools> {
    const { fixture } = await devMock(t)
    const real = await appApi(fixture.config.origin)
    let templateBatch = 'none yet'
    const app: AppApi = {
      ...real,
      async send(path, body, method) {
        // This fixture serves no agent routes, and starts no sessions to pause.
        if (path.endsWith('/agents/pause')) {
          return undefined as never
        }
        if (path.endsWith('/preparations')) {
          await settle(fixture)
          // The mock's writer is staff, and a designated server's isn't.
          if (path.includes(templateBatch)) {
            return { status: 'blocked', issues: [{ code: 'template_needs_staff' }] } as never
          }
        }
        const reply = await real.send<{ id: string; status?: string }>(path, body, method)
        // Nothing works on it between tries here, so waiting would change nothing.
        assert.notStrictEqual(reply?.status, 'blocked', JSON.stringify(reply))
        if (path === '/batches' && (body as { title: string }).title.endsWith('new template')) {
          templateBatch = reply.id
        }
        const runId = /^\/runs\/(.+)\/start$/.exec(path)?.[1]
        if (runId) {
          await applyDispatched(fixture, await newestDispatch(fixture, runId))
          await sendFiles(fixture)
        }
        return reply as never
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
          return { partImage: partImage ? first : undefined, stockImage: second! }
        },
        async datasheet(batchId, lotId) {
          const pdf = await seedOriginal(fixture, batchId, 'application/pdf')
          await selectDatasheet(fixture, batchId, lotId, pdf)
          return pdf.version
        },
      },
    }
  }

  /** Match compares each batch with every other left open, so they are made in `qualify`'s order. */
  test('every batch passes with the ones before it still open', { timeout: 300_000 }, async (t) => {
    const given = await tools(t)
    await draftedTemplate(given)
    const part = await newPartRound(given)
    await existingPartRound(given, part)
    await versionHold(given, part, {
      run: async (command) => (command === 'ps' ? 'proxy1' : ''),
      open: async () => ({ port: 1, writes: [], close: async () => undefined }),
      answering: async () => true,
      say: () => undefined,
    })
    await crashedFiles(given, part, { runnerPid: 1 })
    const wrong = given.report.findings().filter(({ outcome }) => outcome !== 'passed')
    // The mock's runs start at once, and send every file before one could be killed.
    assert.deepEqual(
      wrong.map(({ outcome, name }) => [outcome, name]),
      [
        ['failed', 'the run waits, saying the version isn’t supported'],
        ['not_checked', 'a round whose files a crash cut short'],
      ],
    )
    assert.isAbove(given.report.findings().length, 50)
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
