import { partTransferKey } from '#/execution/attachments/part-attachment-plan.ts'
import type { DeletedRecords, TargetModel, TargetRecord } from './deleted-records.ts'
import { locationCreateKey, logicalEffectKey, type EffectsPlan } from './effects-plan.ts'
import type { SupportedState } from './effects-state.service.ts'
import { isRealServerVersion } from './effects-version.ts'
import { isStockStepKind, stockAttachmentKey } from './stock-steps.ts'
import { gapsFillKey, partImageKey } from './stage-effects-scope.ts'

/** A file effect (attachment, datasheet, Part image) is confirmed only by a verified download from its expected Part. */
export function fileExpectation(
  plan: EffectsPlan,
  operation: { operationKey: string; kind: string },
) {
  if (operation.kind === 'part_attachment') {
    const transfer = plan.partAttachments.find(
      (item) => partTransferKey(item) === operation.operationKey,
    )
    return transfer
      ? {
          part: transfer.part,
          partOperationKey: transfer.partOperationKey,
          blobDigest: transfer.version.blobDigest,
        }
      : undefined
  }
  if (operation.kind === 'part_image') {
    const binding = plan.partImages?.find((item) => partImageKey(item) === operation.operationKey)
    return binding
      ? {
          part: binding.part,
          partOperationKey: binding.partOperationKey,
          blobDigest: binding.version.blobDigest,
        }
      : undefined
  }
  if (operation.kind === 'stock_attachment') {
    const attachment = plan.attachments.find(
      (item) => stockAttachmentKey(item.artifactKey) === operation.operationKey,
    )
    // The expected item is the one the stock line's own create was confirmed as.
    return attachment
      ? {
          part: null,
          partOperationKey: attachment.stockOperationKey,
          blobDigest: attachment.blobDigest,
        }
      : undefined
  }
  if (operation.kind === 'datasheet_fill') {
    const fill = plan.gapsFills?.find((item) => gapsFillKey(item) === operation.operationKey)
    return fill?.kind === 'datasheet'
      ? { part: fill.part, partOperationKey: null, blobDigest: fill.version.blobDigest }
      : undefined
  }
  return undefined
}

const CREATED_MODELS: Readonly<Record<string, TargetModel>> = {
  create_part: 'Part',
  create_stock: 'StockItem',
  manufacturer: 'ManufacturerPart',
  create_location: 'StockLocation',
}

/** The one record a create made that later effects need, or null for any other effect. */
export function createdRecord(
  state: Pick<SupportedState, 'kind' | 'remotePks'>,
): TargetRecord | null {
  if (state.remotePks.length !== 1) {
    return null
  }
  const model = Object.hasOwn(CREATED_MODELS, state.kind) ? CREATED_MODELS[state.kind] : null
  return model ? { model, pk: state.remotePks[0] } : null
}

function madeBy(states: readonly SupportedState[], key: string | null | undefined) {
  const create = states.find((item) => item.operationKey === key)
  return create ? createdRecord(create) : null
}

/**
 * The Part or stock item an effect is written to: the one the plan names, or the one an earlier
 * create of this run made. Null while that isn't known, and for a create that is written to none.
 * A link is left out: its own item read settles it as `link_item_missing`.
 */
export function writtenTo(
  plan: EffectsPlan,
  state: SupportedState,
  states: readonly SupportedState[],
): TargetRecord | null {
  const part = (pk: string | null, key: string | null): TargetRecord | null =>
    pk === null ? madeBy(states, key) : { model: 'Part', pk }

  if (state.kind === 'create_stock') {
    const line = plan.operations.find((item) => item.operationKey === state.operationKey)
    return line ? part(line.part, line.partOperationKey) : null
  }
  if (state.kind === 'parameter_fill') {
    const fill = plan.gapsFills?.find((item) => gapsFillKey(item) === state.operationKey)
    return fill ? part(fill.part, null) : null
  }
  if (['parameter', 'manufacturer', 'supplier'].includes(state.kind)) {
    const subject = plan.effects.find(
      (item) => item.operationKey === state.operationKey,
    )!.partSubjectId
    const prior = plan.parts.find((item) => item.subjectId === subject)?.prior
    return part(prior?.pk ?? null, logicalEffectKey(subject, 'create_part'))
  }
  if (state.kind === 'stock_tags') {
    const step = plan.effects.find((item) => item.operationKey === state.operationKey)
    return madeBy(states, step?.dependencies[0])
  }
  const file = fileExpectation(plan, state)
  return file ? part(file.part, file.partOperationKey) : null
}

/**
 * The record an effect's body names besides the one it is written to: a supplier Part's
 * manufacturer Part, a stock line's location, or a new location's parent.
 */
function alsoNamed(
  plan: EffectsPlan,
  state: SupportedState,
  states: readonly SupportedState[],
): TargetRecord | null {
  if (state.kind === 'supplier') {
    const effect = plan.effects.find((item) => item.operationKey === state.operationKey)
    const manufacturer = states.find(
      (item) => item.kind === 'manufacturer' && effect?.dependencies.includes(item.operationKey),
    )
    return madeBy(states, manufacturer?.operationKey)
  }
  if (state.kind === 'create_location') {
    const location = plan.locations?.find(
      (item) => locationCreateKey(item.draftId) === state.operationKey,
    )
    return location?.spec.parent ? { model: 'StockLocation', pk: location.spec.parent } : null
  }
  if (state.kind !== 'create_stock') {
    return null
  }
  const line = plan.operations.find((item) => item.operationKey === state.operationKey)
  return line?.location
    ? { model: 'StockLocation', pk: line.location }
    : madeBy(states, line?.locationOperationKey)
}

/**
 * Marks each effect never sent that needs a record proven deleted, and each stock line whose new
 * location is so marked, since that location will never be made. A confirmed effect whose Part or
 * stock item is proven deleted is marked apart: it happened, but its record may now be on nothing.
 */
export function withDeletedTargets(
  plan: EffectsPlan,
  states: SupportedState[],
  deleted: DeletedRecords,
) {
  const marked = states.map((state) => {
    const parent = writtenTo(plan, state, states)
    if (state.certainty === 'confirmed') {
      return deleted.has(parent) ? { ...state, parentDeleted: true } : state
    }
    const waiting = state.certainty === 'none' && !state.conflict
    const needs = [parent, alsoNamed(plan, state, states)]
    return waiting && needs.some((record) => deleted.has(record))
      ? { ...state, targetDeleted: true }
      : state
  })
  const neverMade = marked.flatMap((state) =>
    state.kind === 'create_location' && state.targetDeleted ? state.operationKey : [],
  )
  const unplaced = plan.operations.flatMap((line) =>
    line.locationOperationKey && neverMade.includes(line.locationOperationKey)
      ? line.operationKey
      : [],
  )
  return marked.map((state) =>
    unplaced.includes(state.operationKey) ? { ...state, targetDeleted: true } : state,
  )
}

/** Whether a step never sent may still be: the rule its offer, its selection and the cutover share. */
export function resumable(
  state: Pick<SupportedState, 'certainty' | 'conflict' | 'dependencyUnconfirmed' | 'targetDeleted'>,
) {
  return (
    state.certainty === 'none' &&
    !state.conflict &&
    !state.dependencyUnconfirmed &&
    !state.targetDeleted
  )
}

/**
 * A link needs its line's create, and tags and stock attachments their line's create and link. Until
 * `dependencyMet` holds for each, the step is never sent, so resuming it would do nothing.
 */
export function withUnconfirmedDependencies(plan: EffectsPlan, states: SupportedState[]) {
  if (!isRealServerVersion(plan.version)) {
    return states
  }
  return states.map((state) => {
    if (!isStockStepKind(state.kind)) {
      return state
    }
    const effect = plan.effects.find((item) => item.operationKey === state.operationKey)
    const unconfirmed = (effect?.dependencies ?? []).some(
      (key) =>
        !dependencyMet(
          state.kind,
          states.find((item) => item.operationKey === key),
        ),
    )
    return unconfirmed ? { ...state, dependencyUnconfirmed: true } : state
  })
}

/**
 * Whether a stock step of this kind may be sent on this dependency. Apply's gates, `stepRecovery`
 * and `dependencyUnconfirmed` all ask it, so an offered resume or resend always sends. A link or
 * tags step reads what its item holds now, so it needs only attributed records; a stock
 * attachment also needs them still usable (`recordUsable`).
 */
export function dependencyMet(kind: string, dependency: CreatedRecord | undefined) {
  if (kind === 'link_stock_barcode' || kind === 'stock_tags') {
    return dependencyAttributed(dependency)
  }
  return recordUsable(dependency)
}

type CreatedRecord = Pick<
  SupportedState,
  'certainty' | 'remotePks' | 'verification' | 'recordDeleted'
>

/**
 * Whether later work may use the record a create made: confirmed with one PK, not proven deleted,
 * and not inspected as missing, changed or unreadable. A stock create doesn't ask this of its new
 * Part: it reads the Part again before it sends (`effects-preconditions.service.ts`), and stops if
 * the Part is gone or no longer has its approved name, category and tags.
 */
export function recordUsable(create: CreatedRecord | undefined): create is CreatedRecord {
  const inspectedBad =
    create?.verification === 'missing_or_changed' || create?.verification === 'unavailable'
  return dependencyAttributed(create) && !inspectedBad && !create?.recordDeleted
}

/** Confirmed as one record, whatever an inspection found since. */
function dependencyAttributed(
  dependency: Pick<SupportedState, 'certainty' | 'remotePks'> | undefined,
) {
  return dependency?.certainty === 'confirmed' && dependency.remotePks.length === 1
}
