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
import { inventreeUser, token, type InventreeUser } from './inventree-user.ts'
import { qualificationReport } from './report.ts'
import { relay } from './relay.ts'
import { completesItself, lostReplies, missingNumbers, twoRounds } from './orders.ts'
import { draftedTemplate, existingPartRound, newPartRound, type RoundTools } from './rounds.ts'

useSystemClock()

const AUTO_COMPLETE = 'PURCHASEORDER_AUTO_COMPLETE'

describe('rounds', () => {
  /** The qualification's rounds against the app and the mock, whose runner works in this process. */
  async function tools(t: TestHooks) {
    const { fixture, move } = await devMock(t)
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
        const wanted = JSON.stringify(reply).includes('order_sku_required')
        assert.isFalse(reply?.status === 'blocked' && !wanted, JSON.stringify(reply))
        if (path === '/batches' && (body as { title: string }).title.endsWith('new template')) {
          templateBatch = reply.id
        }
        const runId = /^\/runs\/(.+)\/(?:start|recover)$/.exec(path)?.[1]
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
    const given: RoundTools = {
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
        // The one existingPartRound uses too, so no test runs both.
        unknownSeller: '603',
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
    return { ...given, fixture, move }
  }

  const wrong = ({ report }: RoundTools) =>
    report
      .findings()
      .filter(({ outcome }) => outcome !== 'passed')
      .map(({ name, text }) => `${name}: ${text}`)

  /** Match compares each batch with every other left open, so they are made in `qualify`'s order. */
  test('every round passes with the batches before it still open', async (t) => {
    const given = await tools(t)
    await draftedTemplate(given)
    const part = await newPartRound(given)
    await existingPartRound(given, part)
    assert.strictEqual(wrong(given).join('\n'), '')
    assert.isAbove(given.report.findings().length, 40)
  })

  test('an order takes two rounds, and is found complete', async (t) => {
    const { fixture, ...given } = await tools(t)
    await fixture.fake.setOrderSetting(AUTO_COMPLETE, false)
    await twoRounds(given, await newPartRound(given))
    assert.strictEqual(wrong(given).join('\n'), '')
  })

  test('each choice for a missing number does as it says', async (t) => {
    const { fixture, ...given } = await tools(t)
    await fixture.fake.setOrderSetting(AUTO_COMPLETE, false)
    await missingNumbers(given, await newPartRound(given))
    assert.strictEqual(wrong(given).join('\n'), '')
  })

  test('an order that completes itself passes, and the setting goes back', async (t) => {
    const { fixture, ...given } = await tools(t)
    await fixture.fake.setOrderSetting(AUTO_COMPLETE, false)
    const admin: InventreeUser = {
      ...given.users.writer,
      async send(_method, path, body) {
        await fixture.fake.setOrderSetting(AUTO_COMPLETE, (body as { value: boolean }).value)
        return given.users.reader.get(path)
      },
    }
    const part = await newPartRound(given)
    await completesItself(given, part, { admin, say: () => undefined })
    assert.strictEqual(wrong(given).join('\n'), '')
  })

  test('an order round passes when each write’s first reply is lost', async (t) => {
    const { fixture, move, ...given } = await tools(t)
    await fixture.fake.setOrderSetting(AUTO_COMPLETE, false)
    const part = await newPartRound(given)
    const { writer } = given.users
    given.users.writer = {
      ...writer,
      // The app never lists notes, so the mock has no such answer.
      async get(path) {
        if (!path.startsWith('/api/note/?')) {
          return writer.get(path)
        }
        const results = await fixture.fake.notes('purchaseorder')
        return { status: 200, body: { results }, bytes: Buffer.alloc(0) }
      },
    }
    let origin = ''
    await lostReplies(given, part, {
      async run(action, container) {
        if (container === 'proxy' && action === 'stop') {
          origin = await move(0)
        } else if (container === 'proxy' && action === 'start') {
          await move()
        }
        return { ps: 'proxy', run: 'second', port: '127.0.0.1:1' }[action!] ?? ''
      },
      openRelay: (_port, _upstream, writes) => relay(fixture.fake.port, origin, writes),
      answering: async () => true,
      say: () => undefined,
    })
    assert.strictEqual(wrong(given).join('\n'), '')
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
