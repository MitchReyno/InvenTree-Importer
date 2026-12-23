import type { Pool } from 'pg'
import { canonical } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, test } from 'vitest'
import { caseNamed } from '#test/support/inventree-recordings.ts'
import type { EffectsPlan } from './effects-plan.ts'
import { linkFactsFor } from './link-facts.service.ts'
import { keyHash } from './stock-scan.ts'

const RUN = testId('a', 1)
const LINK = testId('a', 2)
const STOCK = testId('a', 3)
const BARCODE = 'bench-key'
const ITEM = '41'

const plan = {
  effects: [
    {
      kind: 'link_stock_barcode',
      operationKey: LINK,
      dependencies: [STOCK],
      input: { barcode: BARCODE },
    },
  ],
} as unknown as EffectsPlan

interface Intent {
  kind: 'create' | 'read' | 'verify'
  request?: object
  recovery?: string
  certainty?: string
  reply?: { status: number; body: unknown }
  key?: string
}

const send = (fields: Partial<Intent> = {}): Intent => ({
  kind: 'create',
  certainty: 'unknown',
  ...fields,
})
const itemRead = (barcode_hash: string, status = 200): Intent => ({
  kind: 'read',
  request: { kind: 'get_stock', step: 'before_link', pk: ITEM },
  reply: { status, body: { pk: Number(ITEM), barcode_hash } },
})

/** A link's read-back: a scan of its own key, answered as InvenTree was recorded answering. */
const readBack = (name: 'barcode_scan_hit' | 'barcode_scan_miss'): Intent => {
  const { status, body } = caseNamed(name).response
  const own = { barcode_data: BARCODE, barcode_hash: keyHash(BARCODE) }
  return {
    kind: 'verify',
    request: { kind: 'scan_key', step: 'read_back', barcode: BARCODE, pk: ITEM },
    reply: { status, body: { ...(body as object), ...own } },
  }
}

/** The link's facts once `intents` have been journalled in this order, from sequence 1. */
async function facts(intents: Intent[], receipts: { sequence: number; outcome: string }[] = []) {
  const { pool } = fakePool([
    {
      match: /from "executor_supported_intent"/,
      reply: ([run]) =>
        run !== RUN
          ? []
          : intents.map((intent, index) => [
              testId('c', index + 1),
              intent.key ?? LINK,
              intent.kind,
              index + 1,
              Buffer.from(canonical(intent.request ?? { kind: 'link_stock_barcode' })),
              intent.recovery ?? null,
              intent.certainty ?? null,
              intent.reply?.status ?? null,
              intent.reply ? Buffer.from(JSON.stringify(intent.reply.body)) : null,
            ]),
    },
    {
      match: /from "executor_supported_assessment"/,
      reply: ([run]) =>
        run !== RUN
          ? []
          : receipts.map(({ sequence, outcome }) => [
              LINK,
              testId('c', sequence),
              outcome,
              sequence,
            ]),
    },
  ])
  return (await linkFactsFor(pool as unknown as Pool, RUN, plan)).get(LINK)
}

describe('link-facts.service', () => {
  test('a link never tried has nothing to recover', async () => {
    assert.deepEqual(await facts([]), {
      resent: false,
      latestLink: null,
      resendBlocked: null,
      stockKey: STOCK,
      receipt: null,
    })
  })

  test('a send counts unless it is proved never to have left', async () => {
    assert.strictEqual((await facts([send(), send({ certainty: 'none' })]))?.latestLink, 1)
    // A send with no result yet may have left.
    assert.strictEqual((await facts([send(), send({ certainty: undefined })]))?.latestLink, 2)
    const never = send({ recovery: 'resend_link', certainty: 'none' })
    assert.isFalse((await facts([send(), never]))?.resent)
    assert.isTrue((await facts([send(), send({ recovery: 'resend_link' })]))?.resent)
  })

  test('only an item with no barcode, or this one, can be linked again', async () => {
    const blocked = async (...reads: Intent[]) => (await facts([send(), ...reads]))?.resendBlocked

    assert.isNull(await blocked(itemRead('')))
    assert.isNull(await blocked(itemRead(keyHash(BARCODE))))
    assert.strictEqual(await blocked(itemRead(keyHash('other'))), 2)
    assert.strictEqual(await blocked(itemRead('', 500)), 2)
  })

  test('the latest answered item read decides, and only after the latest send', async () => {
    const other = itemRead(keyHash('other'))

    assert.isNull((await facts([send(), other, itemRead('')]))?.resendBlocked)
    assert.isNull((await facts([send(), other, send()]))?.resendBlocked)
    // A read whose reply was lost, or of something else, says nothing.
    const lost: Intent = { ...other, reply: undefined }
    const scan: Intent = { ...readBack('barcode_scan_miss'), kind: 'read' }
    assert.strictEqual((await facts([send(), other, lost, scan]))?.resendBlocked, 2)
  })

  test('another effect’s requests are not its own, and the last receipt is kept', async () => {
    const own = await facts(
      [send(), send({ key: STOCK }), readBack('barcode_scan_miss'), readBack('barcode_scan_hit')],
      [
        { sequence: 3, outcome: 'missing_or_changed' },
        { sequence: 4, outcome: 'matches' },
      ],
    )

    assert.strictEqual(own?.latestLink, 1)
    assert.deepEqual(own?.receipt, { sequence: 4, intentId: testId('c', 4), outcome: 'matches' })
  })

  test('a plan with no link reads nothing', async () => {
    const { pool } = fakePool([])

    const none = await linkFactsFor(pool as unknown as Pool, RUN, {
      effects: [],
    } as unknown as EffectsPlan)
    assert.strictEqual(none.size, 0)
  })
})
