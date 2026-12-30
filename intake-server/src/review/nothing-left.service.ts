import type { PoolClient } from 'pg'
import { confirmedChoices } from '#/capture/reads.service.ts'
import type { Claim } from '#/execution/claims.service.ts'
import { draftCreateKey, referencePk } from '#/execution/effects/catalogue-plan.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import { isStockStepKind } from '#/execution/effects/stock-steps.ts'
import { plannedField, plannedKeys, type PlannedKey } from './earlier-rounds.service.ts'

type Conflict = NonNullable<SupportedState['conflict']>

/** Conflicts where InvenTree had something in the step's place, or the operator chose to go without it. */
const NOTHING_TO_ADD: ReadonlySet<Conflict> = new Set([
  'parameter_present',
  'parameter_filled',
  'manufacturer_part_present',
  'supplier_part_present',
  'datasheet_present',
  'image_present',
  'tags_conflict',
  'attribution_key_unlinked',
  'link_not_attributed',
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
  /** The lots it was for, without those a change to an existing Part was never confirmed for. */
  lots: readonly StepLot[]
  /** The operator cleared, for every lot, what the step was to change on an existing Part. */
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

/**
 * The lots that still confirm each change a plan has for an existing Part, by step. Lots may add
 * parts of different companies to one Part, so another company's isn't this one's. A step is left
 * out when it is no such change, or nothing says who confirmed it.
 */
export async function wantedChanges(
  client: PoolClient,
  batchId: string,
  plan: EffectsPlan,
  states: readonly SupportedState[],
) {
  const lotIds = plan.operations.map((line) => line.operationKey)
  const confirmed = await confirmedChoices(client, batchId, lotIds)

  const names = (key: PlannedKey, chosen: string) => {
    if (key.kind !== 'company' || chosen === key.company) {
      return true
    }
    const pk = companyPk(plan, states, key.company)
    return pk !== null && pk === companyPk(plan, states, chosen)
  }

  const wanted = new Map(
    plannedKeys(plan).flatMap(({ key, operationKey }): [string, ReadonlySet<string>][] => {
      const field = plannedField(key)
      const said = lotIds.filter((lotId) => confirmed.has(`${lotId}:${field}`))
      const wanting = said.filter((lotId) => {
        const chosen = confirmed.get(`${lotId}:${field}`)
        return typeof chosen === 'string' && names(key, chosen)
      })
      return said.length ? [[operationKey, new Set(wanting)]] : []
    }),
  )
  // A file for an added manufacturer part goes nowhere without it.
  for (const { kind, operationKey, dependencies } of plan.effects) {
    if (
      kind === 'manufacturer_datasheet' &&
      dependencies.some((key) => wanted.get(key)?.size === 0)
    ) {
      wanted.set(operationKey, new Set())
    }
  }
  return wanted
}

/**
 * Whether a step made a company only for other steps, all of which are answered for. Nobody asks for
 * the company itself.
 */
export function madeForNothing(
  plan: EffectsPlan,
  { kind, operationKey }: SupportedState,
  answered: ReadonlySet<string>,
) {
  const supplier = plan.companies?.find(
    (item) => item.onlyForParts && draftCreateKey(item) === operationKey,
  )
  if (kind !== 'create_manufacturer' && !supplier) {
    return false
  }
  const users = plan.effects.filter(({ dependencies }) => dependencies.includes(operationKey))
  return users.length > 0 && users.every((user) => answered.has(user.operationKey))
}
