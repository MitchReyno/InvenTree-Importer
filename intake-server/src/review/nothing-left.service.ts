import type { PoolClient } from 'pg'
import { confirmations } from '#/capture/reads.service.ts'
import type { Claim } from '#/execution/claims.service.ts'
import { draftCreateKey, referencePk } from '#/execution/effects/catalogue-plan.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { manufacturerDatasheetKey } from '#/execution/effects/manufacturer-datasheets.ts'
import { linesNeeding } from '#/execution/effects/needing-lines.ts'
import { isStockStepKind } from '#/execution/effects/stock-steps.ts'
import { plannedField, plannedKeys, type PlannedKey } from './earlier-rounds.service.ts'

type Conflict = NonNullable<SupportedState['conflict']>

/**
 * Conflicts found before sending, where InvenTree had something in the step's place. One found after
 * a lost send isn't here: that send may still land, so somebody should look.
 */
const NOTHING_TO_ADD: ReadonlySet<Conflict> = new Set([
  'parameter_present',
  'parameter_filled',
  'manufacturer_part_present',
  'supplier_part_present',
  'datasheet_present',
  'image_present',
  'tags_conflict',
  'attribution_key_unlinked',
] as const)

/** A lot of the round that a step was for, as the batch has it now. */
export interface StepLot {
  id: string
  retired: boolean
  excluded: boolean
  /** The round that has the lot, if any. */
  live: Pick<Claim, 'runId'> | null
}

/** A step its round never made, and what a later round could do about it. */
export interface UnmadeStep {
  state: SupportedState
  /** The lots that ask for it (`stepAskers`), or else all that need it. */
  lots: readonly StepLot[]
  /** The operator cleared, for every lot, the change to an existing Part it was for. */
  cleared: boolean
  /** What it was for was made by this round, so no later one can send it. */
  onlyByHand: boolean
  /** The step makes a record, or part of one, that isn't in InvenTree either. */
  recordUnmade: boolean
}

const isOpen = (lot: StepLot) => !lot.retired && !lot.excluded && !lot.live

/**
 * Whether nobody has anything left to do about a step no later round took up. Whatever can't be
 * shown to be settled still asks.
 */
export function nothingLeft(runId: string, step: UnmadeStep) {
  const { state, lots, cleared, onlyByHand, recordUnmade } = step
  if (cleared) {
    return true
  }
  if (lots.some(isOpen)) {
    return false
  }
  // Keeping a record says at once that nothing which needs it is sent.
  if (state.ruledOutBy === 'kept_as_found') {
    return true
  }
  if (state.conflict && NOTHING_TO_ADD.has(state.conflict)) {
    return true
  }

  const settledFor = ({ retired, live }: StepLot) => {
    if (live) {
      // A later round could have sent it, so that round left it out because it wasn't wanted.
      return live.runId !== runId
    }
    // The lots a split or merge made ask for what they are to add, but not for a change to a Part.
    return !retired || recordUnmade || isStockStepKind(state.kind)
  }

  return !onlyByHand && lots.length > 0 && lots.every(settledFor)
}

/** The PK a company of the plan has, whether it was named by that or by a draft; null for none yet. */
function companyPk(plan: EffectsPlan, states: readonly SupportedState[], id: string) {
  const drafts = [...(plan.catalogue ?? []), ...(plan.companies ?? [])]
  if (!drafts.some(({ draftId }) => draftId === id)) {
    return id
  }
  return referencePk(
    drafts,
    { draftId: id },
    (key) => states.find(({ operationKey }) => operationKey === key)?.remotePks[0] ?? null,
  )
}

/** The lots each step is for, as far as anything narrows them down from all that use its record. */
export type Askers = ReadonlyMap<string, ReadonlySet<string>>

/**
 * The lots that ask for each step that comes of a change to an existing Part. This is the one place
 * that decides it: other lots on the same Part never count.
 *
 * - A change is for the lots that confirmed that very value, or company and number, and haven't
 *   cleared it since. One that confirmed something else for the same field never asked for this.
 * - A file for a manufacturer part is for the lots that chose that part. When InvenTree has it
 *   already the plan doesn't say whose it is, so every lot with a choice for the Part counts.
 * - A company made only for other steps is for their lots.
 *
 * An empty set means it was cleared. A step is left out when nothing says who asked for it, and is
 * then for every line that needs it (`linesNeeding`).
 */
export async function stepAskers(
  client: PoolClient,
  batchId: string,
  plan: EffectsPlan,
  states: readonly SupportedState[],
): Promise<Askers> {
  const lotIds = plan.operations.map((line) => line.operationKey)
  const all = await confirmations(client, batchId, lotIds)

  /** The lots that asked for it and haven't cleared the field since, or null when none ever asked. */
  const stillAsking = (field: string, isIt: (choice: string, number: string | null) => boolean) => {
    const asking = new Map<string, boolean>()
    for (const { lotId, field: said, choice, number } of all) {
      if (said !== field) {
        continue
      }
      if (choice !== null && isIt(choice, number)) {
        asking.set(lotId, true)
      } else if (choice === null && asking.has(lotId)) {
        asking.set(lotId, false)
      }
    }
    return asking.size ? new Set([...asking.keys()].filter((lotId) => asking.get(lotId))) : null
  }

  const isChange = (key: PlannedKey) => (choice: string, number: string | null) => {
    switch (key.kind) {
      case 'parameter':
        return choice === key.value
      case 'company': {
        const pk = companyPk(plan, states, key.company)
        const same =
          choice === key.company || (pk !== null && pk === companyPk(plan, states, choice))
        return same && number === key.number
      }
      // Chosen as evidence, which no lot confirms here.
      case 'datasheet':
      case 'part_image':
        return false
    }
  }

  const askers = new Map<string, ReadonlySet<string>>()
  for (const { key, operationKey } of plannedKeys(plan)) {
    const lots = stillAsking(plannedField(key), isChange(key))
    if (lots) {
      askers.set(operationKey, lots)
    }
  }
  for (const item of plan.manufacturerDatasheets ?? []) {
    const { part, manufacturerPart: target } = item
    const lots =
      'operationKey' in target
        ? askers.get(target.operationKey)
        : stillAsking(`${part}:manufacturer`, () => true)
    if (lots) {
      askers.set(manufacturerDatasheetKey(item), lots)
    }
  }

  const ofUser = (key: string) =>
    askers.get(key) ?? linesNeeding(plan, key).map((line) => line.operationKey)

  for (const { kind, operationKey } of plan.effects) {
    if (kind === 'create_manufacturer' || isForPartsOnly(plan, operationKey)) {
      const users = plan.effects.filter(({ dependencies }) => dependencies.includes(operationKey))
      if (users.some((user) => askers.has(user.operationKey))) {
        askers.set(operationKey, new Set(users.flatMap((user) => [...ofUser(user.operationKey)])))
      }
    }
  }
  return askers
}

/** Whether a step makes a supplier that no stock or order names, only supplier parts. */
const isForPartsOnly = (plan: EffectsPlan, operationKey: string) =>
  Boolean(
    plan.companies?.some((item) => item.onlyForParts && draftCreateKey(item) === operationKey),
  )
