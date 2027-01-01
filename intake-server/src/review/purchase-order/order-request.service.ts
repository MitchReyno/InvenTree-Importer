import type { PoolClient } from 'pg'
import type { CaptureSnapshotDto, ManualIssueDto } from '@invimport/contracts'
import { loadReviewContext } from '#/capture/review-context.service.ts'
import type { ClaimsReader, ClaimSource } from '#/execution/claims.service.ts'
import type { CompanyBinding, PartBinding } from '#/execution/effects/effects-plan.ts'
import { orderSpecDigest, orderStepKey } from '#/execution/effects/purchase-order-plan.ts'
import { findPriorRecord } from '#/review/effects-plan.service.ts'
import type { ManualMaterial } from '#/review/model.ts'
import type { OrderAsk, OrderRequest, OtherLot } from './order-facts.ts'
import { refusal } from './order-messages.ts'
import { askedOrder, orderNoteIssues, otherLots, requestedLots } from './order-request.ts'
import { NEW_ORDER_ADVICE } from './order-state.ts'

export interface RequestScope {
  source: ClaimSource
  snapshot: CaptureSnapshotDto
  material: Pick<ManualMaterial, 'effects' | 'selected'>
  parts: readonly PartBinding[]
  companies: readonly CompanyBinding[]
  /** Whether the target has a deployment to make the order. */
  deployed: boolean
}

export interface OrderRound {
  request: OrderRequest
  otherLots: OtherLot[]
  /** What stops the round before anything is read. */
  issues: ManualIssueDto[]
}

type Orders = Awaited<ReturnType<ClaimsReader['orders']>>

/** Every order the source's rounds made, whatever became of it since. */
function madeOrders(orders: Orders) {
  const made = [...orders].flatMap(([draftId, { claims }]) =>
    claims.flatMap(({ state }) => {
      const pk = state?.remotePks[0]
      return pk ? [{ draftId, pk }] : []
    }),
  )
  // Claims come in no fixed order, and two looks at them are compared.
  return made.sort((left, right) => Number(BigInt(left.pk) - BigInt(right.pk)))
}

/** The order an earlier round made for these settings, or why this one can't add to it. */
async function priorOrder(
  claims: ClaimsReader,
  source: ClaimSource,
  orders: Orders,
  { draftId, spec }: Omit<OrderAsk, 'prior'>,
) {
  const found = await findPriorRecord(claims, source, {
    draftId,
    operationKey: orderStepKey(draftId, 'create_order'),
    specDigest: orderSpecDigest(spec),
    record: { kind: 'purchase_order', spec },
  })
  if (typeof found !== 'string') {
    return found
  }
  // Neither of these takes another lot, whatever the settings now say.
  const live = orders.get(draftId)?.live
  if (live?.outcome === 'gone') {
    return refusal(
      'order_ended',
      `This batch’s order was deleted in InvenTree. ${NEW_ORDER_ADVICE}`,
    )
  }
  if (live?.outcome === 'kept') {
    const kept = `You kept order #${live.state?.remotePks[0]} as it is, though it isn’t what this batch asked for.`
    return refusal('order_differs', `${kept} ${NEW_ORDER_ADVICE}`)
  }
  if (found === 'prior_record_spec_changed') {
    return refusal(
      'order_differs',
      'This batch’s order was made with another supplier, number or date. Set them back in Batch settings, or turn the order off and on there to start a new one.',
    )
  }
  return refusal(
    'prior_record_unconfirmed',
    'An earlier round may have made this batch’s order, and that isn’t settled. Check that round’s page, then prepare again.',
  )
}

/**
 * What the batch's settings and lots ask of an order, or null when none is asked for and none was
 * ever made: preparation then does nothing about orders at all.
 */
export async function orderRound(
  client: PoolClient,
  claims: ClaimsReader,
  scope: RequestScope,
): Promise<OrderRound | null> {
  const { source, snapshot, material, parts, companies, deployed } = scope
  const orders = await claims.orders(source)
  const asked = askedOrder(snapshot, companies)
  if (!asked && !orders.size) {
    return null
  }
  const ask = asked && 'code' in asked ? null : asked
  const context = await loadReviewContext(client, snapshot.id)
  const facts = { snapshot, context, ask }
  const lots = requestedLots(facts, material.effects, parts)
  const request: OrderRequest = { ask: null, made: madeOrders(orders), lots }
  if (asked && 'code' in asked) {
    return { request, otherLots: [], issues: [asked] }
  }
  if (!ask) {
    return { request, otherLots: [], issues: [] }
  }
  // TODO(#1896): no one is shown this message. Without a writer, preparation stops before it.
  if (!deployed) {
    const text =
      'This app isn’t set up to make purchase orders in InvenTree. Turn it off in Batch settings, or keep these lots for later.'
    return { request, otherLots: [], issues: [refusal('order_unavailable', text)] }
  }
  const onOrder = lots.some((lot) => lot.onOrder)
  const prior = onOrder ? await priorOrder(claims, source, orders, ask) : null
  if (prior && 'code' in prior) {
    return { request, otherLots: [], issues: [prior] }
  }
  const lotClaims = await claims.lots(
    source.targetId,
    snapshot.lots.map((lot) => lot.contribution_key),
  )
  const added = new Set([...lotClaims].flatMap(([key, chain]) => (chain.live ? [key] : [])))
  return {
    request: { ...request, ask: { ...ask, prior } },
    otherLots: otherLots(facts, material.selected, added),
    issues: prior || !onOrder ? [] : orderNoteIssues(ask),
  }
}
