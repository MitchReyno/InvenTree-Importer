import type {
  CaptureBatchSettingsChangeDto,
  CaptureReferenceDraftDto,
  CaptureSettingsIntentDto,
  CaptureSnapshotDto,
} from '@invimport/contracts'
import { settingsSave, testId } from '@invimport/contracts/testing'
import { captureService, type CaptureHooks } from '#/capture/capture.service.ts'
import { retainSupportedIndex } from '#/execution/effects/effects-index.service.ts'
import {
  authorizeSupportedRequest,
  checkpointSupportedRequest,
  recordSupportedConflict,
} from '#/execution/effects/effects-journal.service.ts'
import { orderStepKey } from '#/execution/effects/purchase-order-plan.ts'
import { contributionBarcode } from '#/execution/plan.ts'
import type { HeldOrder, OrderReader } from '#/inventory/order-reads.ts'
import type { MatchRecordResult } from '#/inventory/read-replies.ts'
import { orderSettings } from '#/review/purchase-order/order-settings.service.ts'
import { COMPANY, reference } from './fake-capture.ts'
import { approvedRows, RUN, STOCK_PLAN } from './fake-executor.ts'
import { fakeManualBatch, observation } from './fake-manual-batch.ts'
import { BATCH } from './fake-manual-run.ts'
import { orderLot, orderOf, orderPlan, PLANNED_SUPPLIER_PART } from './order-plan.ts'
import { heldOrder } from './order-round.ts'
import { orderedSettings, orderSetting } from './order-settings.ts'

const MAKER = testId('8', 23)

/** What became of a round's create of its order. */
type Made = 'waiting' | 'unknown' | 'made' | 'kept' | 'refused'

/** A batch whose settings can ask for an order, over the real save and the real claims on one. */
export function orderedCapture(shown?: MatchRecordResult<HeldOrder>) {
  const world = fakeManualBatch()
  const sells = { kind: 'company', manufacturer: false, supplier: true }
  world.tables.capture_observation!.push(
    observation(COMPANY, 'company', '6', 'Mouser', sells),
    observation(MAKER, 'company', '7', 'Element14', sells),
  )
  const asked: string[] = []
  const reader = {
    order: async (pk: string) => {
      asked.push(pk)
      return shown
    },
  } as unknown as OrderReader
  const hooks: CaptureHooks = {
    afterEdit: async () => undefined,
    orderSettings: orderSettings(world.pool, world.config, shown && reader),
  }
  const service = captureService(world.pool, world.config, hooks)
  const [MOUSER, ELEMENT14] = [reference(COMPANY, 'company', '6'), reference(MAKER, 'company', '7')]
  const setting = orderSetting()

  /** A save of these settings over the batch's own as they are now. */
  const change = async (
    intent: Partial<CaptureSettingsIntentDto> = {},
    supplier = MOUSER,
    drafts: CaptureReferenceDraftDto[] = [],
  ) => {
    const settings = orderedSettings(supplier, setting)
    return settingsSave((await service.read(BATCH)) as CaptureSnapshotDto, {
      ...settings,
      drafts,
      intent: { ...settings.intent, ...intent },
    })
  }

  const edit = async (
    change: CaptureBatchSettingsChangeDto,
  ): Promise<{ code: string; fields?: string[]; snapshot?: CaptureSnapshotDto }> => {
    const revision = String(world.tables.capture_batch![0]!.revision)
    try {
      const key = `save ${revision} ${JSON.stringify(change)}`
      const snapshot = await service.edit(BATCH, key, { expected_revision: revision, change })
      return { code: 'saved', snapshot: snapshot as CaptureSnapshotDto }
    } catch (error) {
      const { code, fields } = error as { code?: string; fields?: string[] }
      if (!code) {
        throw error
      }
      return { code, ...(fields && { fields }) }
    }
  }
  const save = async (...settings: Parameters<typeof change>) => edit(await change(...settings))

  /** Approves a round that makes the order, and journals what became of its create. */
  const order = async (made: Made) => {
    const { deploymentId, targetId, contextId, epoch, continuity, sourceId, originalSourceKey } =
      STOCK_PLAN
    const operations = orderPlan(undefined).plan.operations.map((line) => ({
      ...line,
      barcode: contributionBarcode(originalSourceKey, line.contributionKey),
    }))
    const lots = [orderLot(1, { supplierPart: PLANNED_SUPPLIER_PART }), orderLot(2)]
    const { plan } = orderPlan(
      orderOf({ draftId: setting.draft_id, lots }),
      {},
      {
        ...{ deploymentId, targetId, contextId, epoch, continuity, sourceId, originalSourceKey },
        operations,
      },
    )
    for (const [table, rows] of Object.entries(approvedRows(plan))) {
      world.tables[table]!.push(...rows)
    }
    const { build, capability } = plan
    Object.assign(world.tables.executor_deployment![0]!, { build, capability })
    world.tables.executor_guard![0]!.active_run = RUN.runId
    await retainSupportedIndex(world.client, RUN.runId, plan)
    if (made !== 'waiting') {
      const context = { pool: world.pool, runId: RUN.runId, plan, health: async () => undefined }
      const key = orderStepKey(setting.draft_id, 'create_order')
      const step = plan.effects.find(({ operationKey }) => operationKey === key)!
      const sent = await authorizeSupportedRequest(context, step, 'create', step.input, undefined)
      const reply = {
        unknown: null,
        kept: null,
        made: { status: 201, bytes: Buffer.from('{"pk":12}') },
        refused: { status: 400, bytes: Buffer.from('{"supplier":["Invalid pk"]}') },
      }[made]
      await checkpointSupportedRequest(
        context,
        step,
        'create',
        sent!.intentId,
        reply ? 'response' : 'transport_loss',
        reply,
        { pks: made === 'made' ? ['12'] : [], confirmed: made === 'made' },
      )
      if (made === 'kept') {
        const asked = { kind: 'get_order', order: '12' }
        const read = await authorizeSupportedRequest(context, step, 'verify', asked, undefined)
        const { runId } = RUN
        await recordSupportedConflict(
          world.pool,
          runId,
          key,
          read!.intentId,
          'record_kept_as_found',
        )
      }
    }
    world.tables.executor_guard![0]!.active_run = null
  }
  return { ...world, asked, change, edit, ELEMENT14, order, save, setting }
}

/** What InvenTree shows of an order of this status. */
export const foundOrder = (status: HeldOrder['status']) =>
  ({ kind: 'found', value: heldOrder({ status }) }) as const

/** A batch that asked for an order, with what became of it and what InvenTree now shows of it. */
export async function orderedRound(made: Made, shown?: MatchRecordResult<HeldOrder>) {
  const batch = orderedCapture(shown)
  const { code } = await batch.save()
  if (code !== 'saved') {
    throw new Error(`the batch was not saved: ${code}`)
  }
  await batch.order(made)
  const { setting, save } = batch
  const off = { purchase_order: { ...setting, enabled: false } }
  return { ...batch, turnOff: () => save(off), off }
}
