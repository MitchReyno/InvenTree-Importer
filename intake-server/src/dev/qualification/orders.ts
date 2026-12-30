import { randomUUID } from 'node:crypto'
import {
  emptySettingsIntent,
  isPlaceholderSku,
  type CapturePurchaseOrderDto,
  type ManualPreviewDto,
  type ManualRunDto,
  type MediaSnapshotDto,
} from '@invimport/contracts'
import { INVENTREE_UPLOAD_LIMIT, INVENTREE_UPLOAD_LIMIT_BYTES } from '@invimport/contracts/media'
import { responsePk } from '#/execution/response.ts'
import { newestAttachmentsPath } from '#/inventory/transport.ts'
import { clock } from '#/time/clock.ts'
import {
  approvePrepared,
  blockedBy,
  command,
  finished,
  nameRecord,
  openBatch,
  prepared,
  resumeAll,
  settled,
  type QualificationBatch,
  type RoundScope,
} from './batch.ts'
import { losingReplies, type FrontDoor } from './front-door.ts'
import { digestOf, record, rows, type InventreeUser } from './inventree-user.ts'
import { checkProvenance, checkRun, effectsOf, only, readEffect } from './read-back.ts'
import type { LostWrite } from './relay.ts'
import { plain, run, type RoundTools } from './rounds.ts'
import { unzip } from './unzip.ts'

const NOTE = 'Two bags & a tray'

interface Ordered {
  title: string
  supplier: string
  receiving?: CapturePurchaseOrderDto['receiving']
  missingSku?: CapturePurchaseOrderDto['missing_sku']
  lots?: number
}

interface OrderedBatch {
  batch: QualificationBatch
  number: string
  /** Saves another choice for lots with no number, for the same order. */
  missing(choice: CapturePurchaseOrderDto['missing_sku']): Promise<void>
}

/** A batch of stock for a Part InvenTree has, on an order of its own. */
async function orderedBatch(
  { app, files, records, stamp }: RoundTools,
  part: string,
  { title, supplier, receiving = 'receive', missingSku = 'link', lots = 1 }: Ordered,
): Promise<OrderedBatch> {
  const { location } = records
  const batch = await openBatch(app, { title: `Qualification ${stamp}: ${title}`, location, lots })
  const value = await batch.observe('part', part)
  await batch.edit({ kind: 'part', id: batch.partId, choice: { mode: 'set', value } })
  const reference = await batch.observe('company', supplier)
  // InvenTree is asked for an order with the same number, so each batch has its own.
  const number = `Q-${stamp}-${batch.id.slice(0, 8)}`
  const draftId = randomUUID()

  const missing = (choice: CapturePurchaseOrderDto['missing_sku']) =>
    batch.settings(
      {
        ...emptySettingsIntent(),
        supplier: { absent: false, selection: { mode: 'existing', reference } },
        order: {
          reference: { mode: 'manual', value: number },
          purchase_date: { mode: 'manual', value: '2026-12-01' },
        },
        purchase_order: { enabled: true, draft_id: draftId, receiving, missing_sku: choice },
      },
      NOTE,
    )

  await missing(missingSku)
  // Stock added to a Part InvenTree has needs a photo.
  for (const lotId of batch.lotIds) {
    await files.images(batch.id, lotId, false)
  }
  return { batch, number, missing }
}

/** One round of the batch, with what was shown before it was approved. */
async function round(tools: RoundTools, batch: QualificationBatch, scope: RoundScope) {
  const shown = await prepared(tools.app, batch, scope)
  return { shown, made: await run(tools, await approvePrepared(tools.app, shown)) }
}

const warned = ({ order_plan: plan }: ManualPreviewDto) => plan?.warnings.map(({ code }) => code)

const orderOf = (made: ManualRunDto) => made.round_order?.pk ?? 'none'

/** InvenTree's own statuses of an order (`order/status_codes.py`, 1.7.8). */
const PENDING = 10
const PLACED = 20
const COMPLETE = 30

const listed = async (user: InventreeUser, path: string, what: string) =>
  rows(await user.get(`${path}&limit=100&offset=0`), what)

/** The order, its lines and stock of the Part, as InvenTree holds them now. */
async function readOrder({ writer }: RoundTools['users'], part: string, pk: string) {
  const [order, lines, stock] = [
    record(await writer.get(`/api/order/po/${pk}/`), 200, 'reading the order'),
    await listed(writer, `/api/order/po-line/?order=${pk}`, 'the order’s lines'),
    await listed(
      writer,
      `/api/stock/?part=${part}&include_variants=false&ordering=-creation_date`,
      'the Part’s stock',
    ),
  ]
  return {
    order,
    lines,
    stock: stock.filter((item) => String(item.purchase_order) === pk),
  }
}

const ordersNumbered = (user: InventreeUser, supplier: string, number: string) =>
  listed(user, `/api/order/po/?supplier=${supplier}&search=${number}`, 'the orders of that number')

const notesOn = (user: InventreeUser, order: string) =>
  listed(user, `/api/note/?model_type=purchaseorder&model_id=${order}`, 'the order’s notes')

const received = (lines: Record<string, unknown>[]) =>
  lines.map(({ quantity, received: got }) => [Number(quantity), Number(got)])

/** Two rounds of one order, received: the first leaves it open and the second finishes it. Resolves with the order. */
export async function twoRounds(tools: RoundTools, part: string) {
  const { records, report, users } = tools
  const { batch, number } = await orderedBatch(tools, part, {
    title: 'an order in two rounds',
    supplier: records.supplier,
    lots: 2,
  })
  const [first, second] = batch.lotIds as [string, string]

  const { shown, made } = await round(tools, batch, { lotIds: [first], finishesOrder: false })
  const early = warned(shown)?.includes('order_closes_early')
  report.check('InvenTree leaves an order open until it is completed', false, early)
  checkRun(report, made, [
    'create_order',
    'order_note',
    'create_order_line',
    'issue_order',
    'create_stock',
    'stock_attachment',
  ])
  const pk = orderOf(made)
  const open = await readOrder(users, part, pk)
  report.check(
    'the order is placed and stays open',
    { status: PLACED, supplier: Number(records.supplier), supplier_reference: number },
    only(open.order, ['status', 'supplier', 'supplier_reference']),
  )
  report.check('its line is received', [[1, 1]], received(open.lines))
  const note = await readEffect(users.writer, made, 'order_note')
  report.check(
    'it has its note',
    { text: NOTE, model_id: Number(pk) },
    { text: plain(String(note.content)), model_id: note.model_id },
  )
  report.check(
    'the stock names the order, with a barcode',
    [{ purchase_order: Number(pk), barcode: true }],
    open.stock.map(({ purchase_order, barcode_hash }) => ({
      purchase_order,
      barcode: Boolean(barcode_hash),
    })),
  )
  await checkProvenance(report, users, made)
  await checkArchive(tools, made, 'attached')

  const { made: later } = await round(tools, batch, { lotIds: [second], finishesOrder: true })
  checkRun(report, later, [
    'create_order_line',
    'create_stock',
    'stock_attachment',
    'complete_order',
  ])
  report.check('the second round adds to the same order', pk, orderOf(later))
  const done = await readOrder(users, part, pk)
  report.check('the order is complete', COMPLETE, done.order.status)
  // Packet 2 holds two pieces.
  report.check(
    'both lines are received',
    [
      [1, 1],
      [2, 2],
    ],
    received(done.lines).sort(([a], [b]) => a! - b!),
  )
  report.check('both stock items name it', 2, done.stock.length)
  await checkProvenance(report, users, later, [{ model: 'purchaseorder', pk, earlier: 1 }])
  await checkArchive(tools, later, 'held_already')
  return pk
}

/** The files a zip holds, by their digests, or why it can't be read. */
function filesIn(zip: Buffer) {
  try {
    return unzip(zip)
      .map(({ bytes }) => digestOf(bytes))
      .sort()
  } catch (error) {
    return String(error)
  }
}

/** The order holds one zip, of each photo the batch has, whichever of its rounds sent it. */
async function checkArchive(
  { app, report, users }: RoundTools,
  made: ManualRunDto,
  result: 'attached' | 'held_already',
) {
  report.check(
    'what the app says of the order’s archive',
    result,
    made.record_files?.round_archive?.result,
  )
  const { evidence } = await app.get<MediaSnapshotDto>(`/batches/${made.batch_id}/media`)
  const photos = evidence
    .flatMap(({ versions }) => versions)
    .filter(({ kind }) => kind === 'original')
    .map(({ digest }) => digest)
    .sort()
  const attached = rows(
    await users.writer.get(newestAttachmentsPath('purchaseorder', orderOf(made))),
    'the order’s files',
  )
  const zips = attached
    .map(({ attachment }) => String(attachment))
    .filter((path) => path.endsWith('.zip'))
  report.check('the order has one archive', 1, zips.length)
  for (const path of zips) {
    for (const [who, user] of Object.entries(users)) {
      const { status, bytes } = await user.get(path)
      report.check(
        `it holds the batch’s photos, as the ${who}`,
        { status: 200, photos },
        { status, photos: filesIn(bytes) },
      )
    }
  }
}

/** How long InvenTree takes over the largest archive a round can send. */
export async function largestFile({ report, stamp, users }: RoundTools, order: string) {
  const bytes = Buffer.alloc(INVENTREE_UPLOAD_LIMIT_BYTES, stamp)
  bytes.write('PK')
  const fields = { model_type: 'purchaseorder', model_id: order, comment: 'Qualification' }
  const started = clock.now()
  const { status } = await users.writer.attach(
    fields,
    `largest-${stamp}.zip`,
    bytes,
    'application/zip',
  )
  report.check(`InvenTree takes a zip of ${INVENTREE_UPLOAD_LIMIT}`, 201, status)
  report.note('milliseconds to send it', Math.round(clock.now() - started))
}

/** Each thing a batch can do with a lot whose supplier part number nobody knows. */
export async function missingNumbers(tools: RoundTools, part: string) {
  const { app, records, report, users } = tools
  const supplier = records.unknownSeller
  const { batch, number, missing } = await orderedBatch(tools, part, {
    title: 'an order with no number',
    supplier,
    receiving: 'link',
    missingSku: 'ask',
  })
  const codes = await blockedBy(app, batch, 'order_sku_required')
  report.check('“ask” stops the round', true, codes.includes('order_sku_required'))
  const orders = await ordersNumbered(users.writer, supplier, number)
  report.check('no order was made', 0, orders.length)

  await missing('link')
  const linked = (await round(tools, batch, { finishesOrder: false })).made
  const without = await readOrder(users, part, orderOf(linked))
  report.check('“link” leaves the lot without a line', [], without.lines)
  report.check('its stock still names the order', 1, without.stock.length)
  report.check('the order isn’t placed', PENDING, without.order.status)
  checkRun(report, linked, [
    'create_order',
    'order_note',
    'create_stock',
    'link_stock_barcode',
    'stock_attachment',
  ])

  const placeholder = await orderedBatch(tools, part, {
    title: 'an order with a placeholder number',
    supplier,
    receiving: 'link',
    missingSku: 'placeholder',
  })
  const numbered = (await round(tools, placeholder.batch, { finishesOrder: false })).made
  checkRun(report, numbered, [
    'create_order',
    'order_note',
    'add_supplier_part',
    'create_order_line',
    'create_stock',
    'link_stock_barcode',
    'stock_attachment',
  ])
  const [added] = effectsOf(numbered, 'add_supplier_part')
  const { SKU } = record(
    await users.writer.get(`/api/company/part/${added?.remote_pks[0]}/`),
    200,
    'the placeholder’s supplier part',
  )
  report.check('the supplier part has a placeholder number', true, isPlaceholderSku(String(SKU)))
  const placed = await readOrder(users, part, orderOf(numbered))
  report.check('the lot has a line, with nothing received on it', [[1, 0]], received(placed.lines))
  report.check('its stock names the order', 1, placed.stock.length)
  report.check('this order isn’t placed', PENDING, placed.order.status)
}

const AUTO_COMPLETE = '/api/settings/global/PURCHASEORDER_AUTO_COMPLETE/'

/** With automatic completion on, the app warns first and InvenTree completes the order itself. */
export async function completesItself(
  tools: RoundTools,
  part: string,
  { admin, say }: { admin: InventreeUser; say: (line: string) => void },
) {
  const { records, report, users } = tools

  const setting = async () => record(await admin.get(AUTO_COMPLETE), 200, 'the setting').value

  const before = await setting()
  const was = `it was ${before ? 'on' : 'off'} before`
  say(`  turning on “Auto Complete Purchase Orders” for this check; ${was}`)
  try {
    record(await admin.send('PATCH', AUTO_COMPLETE, { value: true }), 200, 'turning it on')
    const { batch } = await orderedBatch(tools, part, {
      title: 'an order that completes itself',
      supplier: records.supplier,
      lots: 2,
    })
    const scope = { lotIds: batch.lotIds.slice(0, 1), finishesOrder: false }
    const { shown, made } = await round(tools, batch, scope)
    const says = warned(shown)?.includes('order_closes_early')
    report.check('the app warns that the order will close', true, says)
    checkRun(report, made, [
      'create_order',
      'order_note',
      'create_order_line',
      'issue_order',
      'create_stock',
      'stock_attachment',
    ])
    const { order } = await readOrder(users, part, orderOf(made))
    report.check('InvenTree completed the order itself', COMPLETE, order.status)
  } finally {
    // Never throws, so what stopped the check is still what is reported.
    const now = await admin
      .send('PATCH', AUTO_COMPLETE, { value: before })
      .then(setting)
      .catch((error: unknown) => String(error))
    if (now !== before) {
      say(`  “Auto Complete Purchase Orders” may still be on; ${was}`)
    }
    report.check('the setting is as it was', before, now)
  }
}

/** Each write a round makes to its order, in the order it makes them. */
export const ORDER_WRITES: readonly LostWrite[] = [
  { name: 'the order', path: /^\/api\/order\/po\/$/ },
  { name: 'its note', path: /^\/api\/note\/$/ },
  { name: 'its line', path: /^\/api\/order\/po-line\/$/ },
  { name: 'placing it', path: /^\/api\/order\/po\/\d+\/issue\/$/ },
  { name: 'the receipt', path: /^\/api\/order\/po\/\d+\/receive\/$/ },
  { name: 'completing it', path: /^\/api\/order\/po\/\d+\/complete\/$/ },
]

/**
 * Names the order's note, as the app asks: it finds everything else a lost reply left by itself,
 * and never looks for a note.
 */
async function nameNote({ app, users }: RoundTools, run: ManualRunDto) {
  const [note] = await notesOn(users.writer, orderOf(run))
  const { operation_key: key } = effectsOf(run, 'order_note')[0]!
  await nameRecord(app, run.run_id, key, responsePk(note?.pk))
}

/** A round whose every write to the order lands, though its reply is lost. Nothing is made twice. */
export async function lostReplies(tools: RoundTools, part: string, frontDoor: FrontDoor) {
  const { app, records, report, users } = tools
  const { batch, number } = await orderedBatch(tools, part, {
    title: 'an order whose replies are lost',
    supplier: records.supplier,
  })
  let made: ManualRunDto | undefined
  await losingReplies(frontDoor, ORDER_WRITES, async ({ lost }) => {
    const runId = await approvePrepared(app, await prepared(app, batch, { finishesOrder: true }))
    await command(app, runId, 'start')
    const asks = await settled(app, runId)
    report.check(
      'only the note waits for the operator',
      { state: 'recovery_required', unknown: ['order_note'] },
      {
        state: asks.state,
        unknown: (asks.supported_effects ?? [])
          .filter(({ certainty }) => certainty === 'unknown')
          .map(({ kind }) => kind),
      },
    )
    await nameNote(tools, asks)
    await resumeAll(app, runId)
    made = await finished(app, runId)
    report.check(
      'the first reply to each write was lost',
      ORDER_WRITES.map(({ name }) => ({ name, landed: true })),
      lost.map(({ name, status }) => ({ name, landed: status >= 200 && status < 300 })),
    )
  })
  checkRun(report, made!, [
    'create_order',
    'order_note',
    'create_order_line',
    'issue_order',
    'create_stock',
    'stock_attachment',
    'complete_order',
  ])
  const pk = orderOf(made!)
  const { order, lines, stock } = await readOrder(users, part, pk)
  const orders = await ordersNumbered(users.writer, records.supplier, number)
  const notes = await notesOn(users.writer, pk)
  report.check(
    'nothing was made twice',
    { orders: 1, lines: 1, notes: 1, stock: 1 },
    { orders: orders.length, lines: lines.length, notes: notes.length, stock: stock.length },
  )
  report.check('the order is complete', COMPLETE, order.status)
}
