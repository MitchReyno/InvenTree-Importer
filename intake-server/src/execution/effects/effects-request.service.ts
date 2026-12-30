import { sha256 } from '#/db/authority.ts'
import { inventoryBody } from '#/execution/response.ts'
import { LIST_BODY_MAX_BYTES } from '#/inventory/match-reads.ts'
import type { inventoryTransport, MatchListOperation } from '#/inventory/transport.ts'
import type { ApplyDependencies } from '#/execution/apply.service.ts'
import { replyRules, supportedResponseEvidence } from './effects-evidence.ts'
import {
  authorizeSupportedRequest,
  checkpointSupportedRequest,
  type SupportedJournalContext,
  type SupportedRecovery,
  type SupportedRequestKind,
} from './effects-journal.service.ts'
import type { EffectStep } from './effects-step.ts'
import { isOrderAction } from './order-steps.ts'
import { canonical } from '@invimport/contracts/json'
import { isUpdate, writeTarget } from './write-target.ts'

/**
 * How a mutation's response is read: an update (PATCH) answers 200 and is attributed to the
 * record it was sent to; a file (attachment, datasheet or Part image) is confirmed only by a
 * later verified download; a barcode link, tags update, issue or completion is attributed to the
 * record its request names and confirmed only by its read-back, never by its reply.
 */
function mutationShape(step: EffectStep, specification: unknown) {
  const kind = 'kind' in step ? step.kind : 'create_stock'
  return {
    kind,
    successStatus: isUpdate(specification) ? 200 : 201,
    updatedPk: writeTarget(specification),
    replyConfirms: kind !== 'link_stock_barcode' && kind !== 'stock_tags' && !isOrderAction(kind),
    fileConfirmation:
      kind === 'part_attachment' ||
      kind === 'datasheet_fill' ||
      kind === 'part_image' ||
      kind === 'stock_attachment' ||
      kind === 'manufacturer_datasheet',
  }
}

type PagedList = Extract<MatchListOperation, { limit: number }>

/** A list read, bounded as preparation's is, so whatever it planned from can be read again. */
export function performListRead(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  step: EffectStep,
  transport: Pick<ReturnType<typeof inventoryTransport>, 'matchList'>,
  operation: PagedList,
  recovery: SupportedRecovery | undefined,
) {
  // Journal bytes are canonical text, so the page bounds are retained as decimal strings.
  const specification = {
    ...operation,
    limit: String(operation.limit),
    offset: String(operation.offset),
  }
  return performSupportedRequest(
    deps,
    context,
    step,
    'read',
    specification,
    () => transport.matchList(context.plan, operation),
    recovery,
    LIST_BODY_MAX_BYTES,
  )
}

export interface SupportedRequest {
  status: number
  bytes: Buffer
  intentId: string
}

/** One committed intent, at most one physical send, then a result checkpoint. */
export async function performSupportedRequest(
  deps: ApplyDependencies,
  context: SupportedJournalContext,
  step: EffectStep,
  kind: SupportedRequestKind,
  specification: unknown,
  send: () => Promise<Response>,
  recovery: SupportedRecovery | undefined,
  maxBytes = 65536,
): Promise<SupportedRequest | null> {
  await deps.checkpoint?.('before_authorize', kind)
  await context.health()
  const accepted = await authorizeSupportedRequest(context, step, kind, specification, recovery)
  if (!accepted) {
    return null
  }
  const intent = accepted
  await deps.checkpoint?.('intent_committed', kind, intent.intentId)
  let received: { status: number; bytes: Buffer } | null = null
  let outcome: 'response' | 'transport_loss' | 'proven_not_sent' = 'proven_not_sent'
  try {
    await context.health()
  } catch {
    await retain(outcome, received)
    return null
  }
  if (kind === 'create') {
    await deps.gate.witness(
      intent.intentId,
      Buffer.from(intent.planDigest, 'hex'),
      sha256(intent.bytes),
      context.plan.deploymentId,
    )
    await context.health()
  }
  try {
    const response = await send()
    received = { status: response.status, bytes: await inventoryBody(response, maxBytes) }
    outcome = 'response'
  } catch {
    outcome = 'transport_loss'
  }
  await deps.checkpoint?.('response_received', kind, intent.intentId)
  await retain(outcome, received)
  return received ? { ...received, intentId: intent.intentId } : null

  async function retain(recorded: typeof outcome, body: { status: number; bytes: Buffer } | null) {
    const shape = mutationShape(step, specification)
    let evidence = { pks: [] as string[], confirmed: false }
    if (kind === 'create' && body) {
      try {
        const spec = specification as { body: Record<string, string | string[] | null | boolean> }
        evidence = supportedResponseEvidence(
          body.status,
          body.bytes,
          spec.body,
          shape.successStatus,
          replyRules(context.plan.version, shape.kind),
        )
        evidence = {
          pks: evidence.pks,
          confirmed:
            evidence.confirmed &&
            shape.replyConfirms &&
            !shape.fileConfirmation &&
            (shape.updatedPk === null || canonical(evidence.pks) === canonical([shape.updatedPk])),
        }
      } catch {
        /* Retain uncertainty when complete output validation fails. */
      }
    }
    if (kind === 'create' && recorded !== 'proven_not_sent' && shape.updatedPk !== null) {
      // An update can only have changed the record it was sent to, whatever came back.
      evidence = { ...evidence, pks: [shape.updatedPk] }
    }
    await checkpointSupportedRequest(context, step, kind, intent.intentId, recorded, body, evidence)
    await deps.checkpoint?.('result_committed', kind, intent.intentId)
  }
}
