import type { PoolClient } from 'pg'
import type { LotRoundDto, PlannedRoundDto, RoundRefDto } from '@invimport/contracts'
import {
  confirmationTimes,
  contributionKeys,
  excludedLots,
  lotSuccessors,
} from '#/capture/reads.service.ts'
import { allAnswered } from '#/db/database.ts'
import {
  claimsReader,
  outcomeOf,
  type Claim,
  type ClaimChain,
  type ClaimsReader,
} from '#/execution/claims.service.ts'
import { planDrafts } from '#/execution/effects/catalogue-plan.ts'
import { sentTimes } from '#/execution/effects/effects-journal.service.ts'
import { type EffectKind, type EffectsPlan } from '#/execution/effects/effects-plan.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import type { ManufacturerDatasheet } from '#/execution/effects/manufacturer-datasheets.ts'
import { linesNeeding } from '#/execution/effects/needing-lines.ts'
import { isStockStepKind, stockAttachmentKey } from '#/execution/effects/stock-steps.ts'
import { isOrderStepKind } from '#/execution/effects/purchase-order-plan.ts'
import { orderCreateKey } from '#/execution/effects/order-steps.ts'
import {
  datasheetStep,
  deletedNeed,
  neverMade,
  rulingStep,
} from '#/execution/effects/state-rules.ts'
import type { ManualConfig } from './authority.service.ts'
import { plannedKeys, type PlannedKey } from './earlier-rounds.service.ts'
import { lastLook, recordOutcome, type LastLook } from './last-look.service.ts'
import { goesOnMade, nothingLeft, type StepLot } from './nothing-left.service.ts'
import { isOfOrder, lotsOfOrderStep, standsOnOrder } from './order-step.ts'
import { readableRunIds } from './run-access.service.ts'
import { selectRoundNumbers } from './runs.repository.ts'
import { madeBy, plannedWrite, plannedWrites, sameChange, type MadeDrafts } from './same-change.ts'
import {
  everyLotOf,
  withSuccessors,
  readChoices,
  saidSince,
  wantedBy,
  wouldSend,
  type Choices,
  type Wanting,
} from './wanted-by.service.ts'

export type Reader = Pick<ManualConfig, 'actorId' | 'targetContextId'>
type StepKind = NonNullable<LotRoundDto['ruled_out_by']>['kind']

export interface Round {
  ref: RoundRefDto
  number: bigint
  approvedAt: Date
}

/** The import rounds of these runs, each run named only when the reader may open it. */
export async function roundsOf(client: PoolClient, reader: Reader, runIds: readonly string[]) {
  const ids = [...new Set(runIds)]
  const rows = ids.length ? await selectRoundNumbers(client, ids) : []
  const readable = await readableRunIds(client, reader, ids)
  return new Map(
    rows.map((row): [string, Round] => [
      row.run_id,
      {
        ref: {
          round_number: row.round_number,
          run_id: readable.has(row.run_id) ? row.run_id : null,
        },
        number: BigInt(row.round_number),
        approvedAt: row.approved_at,
      },
    ]),
  )
}

const reasonOf = ({ rejected, refusedFields, conflict, targetDeleted }: SupportedState) => ({
  ...(rejected ? { rejected: true as const } : {}),
  ...(refusedFields.length ? { refused_fields: refusedFields } : {}),
  ...(conflict ? { conflict } : {}),
  ...(targetDeleted ? { target_deleted: true as const } : {}),
})

/** What became of a step, and why it made nothing when it didn't. */
function stepFacts(plan: EffectsPlan, states: readonly SupportedState[], state: SupportedState) {
  const ruling = rulingStep(plan, states, state) ?? deletedNeed(plan, states, state)
  return {
    outcome: outcomeOf(state),
    ...reasonOf(state),
    ...(ruling ? { ruled_out_by: { kind: ruling.kind as StepKind, ...reasonOf(ruling) } } : {}),
    ...(state.keyOwner ? { key_owner: state.keyOwner } : {}),
    ...(state.existingRecord ? { existing_record: state.existingRecord } : {}),
  }
}

function lotRound(claim: Claim, round: Round, look: LastLook): LotRoundDto {
  const { plan, states, live } = claim
  const state = look(claim, claim.state)
  const facts = { ...stepFacts(plan, states, state), outcome: recordOutcome(state) }
  const item = state.remotePks.length === 1 ? { stock_item: state.remotePks[0] } : {}
  return { ...round.ref, ...facts, live, ...item }
}

/** The last round that claimed each of these lots, by contribution key. */
export async function lotRounds(
  client: PoolClient,
  reader: Reader,
  chains: ReadonlyMap<string, ClaimChain>,
): Promise<Map<string, LotRoundDto>> {
  const last = [...chains].map(([key, chain]) => [key, chain.last] as const)
  const rounds = await roundsOf(
    client,
    reader,
    last.map(([, { runId }]) => runId),
  )
  const look = await lastLook(
    client,
    last.map(([, claim]) => claim),
  )
  return new Map(
    last.flatMap(([key, claim]) => {
      const round = rounds.get(claim.runId)
      return round ? [[key, lotRound(claim, round, look)] as const] : []
    }),
  )
}

/** One change, fill or image that a lot's rounds planned for an existing Part, by the last of them. */
export interface PlannedStep {
  key: PlannedKey
  round: PlannedRoundDto
}

export interface LotRounds {
  lot_id: string
  /** Whether a round has the lot, whoever may open that round. */
  approved: boolean
  /** The round that has the lot, while no other may add it. */
  claimed_by: LotRoundDto | null
  steps: PlannedStep[]
}

/** The field a key writes, whatever the value: its lot confirms one value for it at a time. */
function fieldOf(key: PlannedKey) {
  switch (key.kind) {
    case 'parameter':
      return `${key.part}:${key.template}`
    case 'company':
      return `${key.part}:${key.role}`
    case 'datasheet':
    case 'part_image':
      return `${key.part}:${key.kind}`
  }
}

function plannedValue(key: PlannedKey) {
  if (key.kind === 'parameter') {
    return { planned: key.value }
  }
  return key.kind === 'company' ? { planned: key.number } : {}
}

/** The sends that made what a plan had for existing Parts. */
function madeIntents(plan: Claim['plan'], states: readonly SupportedState[]) {
  const keys = new Set(plannedKeys(plan).map(({ operationKey }) => operationKey))
  return states.flatMap(({ operationKey, certainty, createIntentId }) =>
    certainty === 'confirmed' && createIntentId && keys.has(operationKey) ? [createIntentId] : [],
  )
}

/** What the rounds of a batch's lots did with each lot, and with what each planned for its Part. */
export async function batchLotRounds(
  client: PoolClient,
  config: Reader & Pick<ManualConfig, 'targetId'>,
  batchId: string,
  lots: readonly { id: string; contribution_key: string }[],
  reader: ClaimsReader = claimsReader(client),
): Promise<LotRounds[]> {
  const chains = await reader.lots(
    config.targetId,
    lots.map((lot) => lot.contribution_key),
  )
  if (!chains.size) {
    return []
  }
  const claims = [...chains.values()].flatMap((chain) => chain.claims)
  const rounds = await roundsOf(
    client,
    config,
    claims.map(({ runId }) => runId),
  )
  const live = [...chains.values()].flatMap((chain) => chain.live ?? [])
  const look = await lastLook(client, live)
  const claimed = lots.filter((lot) => chains.has(lot.contribution_key))
  const confirmed = await confirmationTimes(
    client,
    batchId,
    claimed.map((lot) => lot.id),
  )

  const sent = await sentTimes(
    client,
    claims.flatMap(({ plan, states }) => madeIntents(plan, states)),
  )

  const stepsOf = (lotId: string, chain: ClaimChain) => {
    // Rounds are read oldest first, so the last to plan a field is the one kept.
    const steps = new Map<string, PlannedStep>()
    for (const { plan, states, runId } of chain.claims) {
      const round = rounds.get(runId)
      for (const { key, operationKey } of plannedKeys(plan)) {
        const state = states.find((item) => item.operationKey === operationKey)
        if (!round || !state) {
          continue
        }
        const at = confirmed.get(`${lotId}:${fieldOf(key)}`)
        // What a round made counts as done until a confirmation given after it (`madeByEarlierRounds`).
        const since = sent.get(state.createIntentId ?? '') ?? round.approvedAt
        steps.set(fieldOf(key), {
          key,
          round: {
            ...round.ref,
            ...stepFacts(plan, states, state),
            ...plannedValue(key),
            ...(at && at > since ? { confirmed_since: true as const } : {}),
          },
        })
      }
    }
    return [...steps.values()]
  }

  return claimed.map((lot) => {
    const chain = chains.get(lot.contribution_key)!
    const round = chain.live && rounds.get(chain.live.runId)
    return {
      lot_id: lot.id,
      approved: Boolean(chain.live),
      claimed_by: chain.live && round ? lotRound(chain.live, round, look) : null,
      steps: stepsOf(lot.id, chain),
    }
  })
}

/** Steps that make a new Part or part of one, which go again with it while it was never made. */
const OF_NEW_PART: ReadonlySet<string> = new Set([
  'create_part',
  'parameter',
  'manufacturer',
  'supplier',
])

/** Whether a step puts a datasheet on the manufacturer part of a Part its plan creates. */
const ofNewMaker = (plan: EffectsPlan, step: SupportedState) =>
  datasheetStep(plan, step)?.part === null

/** The claims on what a step makes, or on the new Part it is for; null when it has none. */
async function ownClaims(
  claims: ClaimsReader,
  plan: EffectsPlan,
  state: SupportedState,
): Promise<ClaimChain | null> {
  const { operationKey, kind } = state
  const effect = plan.effects.find((item) => item.operationKey === operationKey)
  if (!effect) {
    return null
  }
  if (isOrderStepKind(kind)) {
    // An order's note goes again only with the order, and its other steps with their lots.
    const withOrder = kind === 'create_order' || kind === 'order_note'
    return withOrder ? claims.record(plan, effect.partSubjectId) : null
  }
  const image = plan.partImages?.find((item) => item.partSubjectId === effect.partSubjectId)
  const ofNewPart =
    OF_NEW_PART.has(kind) ||
    (kind === 'part_image' && image?.partOperationKey) ||
    ofNewMaker(plan, state)
  if (ofNewPart) {
    return claims.part(plan, effect.partSubjectId)
  }
  if (kind === 'part_attachment') {
    const chains = await claims.uploads(plan, effect.input.blob_sha256!)
    return (
      [...chains.values()].find((chain) =>
        chain.claims.some((claim) => claim.operationKey === operationKey),
      ) ?? null
    )
  }
  return kind.startsWith('create_') ? claims.record(plan, effect.partSubjectId) : null
}

/** Whether the pages a whole document goes beside were attached: a later round adds no document alone. */
function besideMadePages(
  plan: EffectsPlan,
  states: readonly SupportedState[],
  { operationKey }: SupportedState,
) {
  const step = plan.effects.find((item) => item.operationKey === operationKey)
  return states.some(
    (state) =>
      state.kind === 'manufacturer_datasheet' &&
      state.certainty === 'confirmed' &&
      step?.kind === state.kind &&
      step.dependencies.includes(state.operationKey),
  )
}

export type Again = {
  may_prepare_again?: true
  prepared_again?: RoundRefDto
  needs_nobody?: true
  wanted_by?: string[]
}

/** What became of the steps a round never made (`preparedAgain`). */
export interface PreparedAgain {
  steps: Map<string, Again>
  /** The records other rounds made for these, which such a step can go on by hand. */
  made: MadeDrafts
  /** Whether a lot that wants the step confirmed its value or company part since. */
  chosenSince: (operationKey: string, at: Date) => boolean
  /** The steps a lot could send in another round now: `may_prepare_again` counts excluded lots too. */
  sendable: ReadonlySet<string>
  /** Whether a lot that wants the step, or one it went into since, is in no round and not excluded. */
  isAwaited: (operationKey: string) => boolean
}

/**
 * The steps never sent on a stock line its round never made. A deleted record rules out the line
 * alone (`withDeletedTargets`).
 */
function onLinesNeverMade(plan: EffectsPlan, states: readonly SupportedState[]) {
  const lost = new Set(
    states.flatMap((state) =>
      state.kind === 'create_stock' && neverMade(state) ? state.operationKey : [],
    ),
  )
  const waiting = new Set(
    plan.effects.flatMap(({ kind, operationKey, dependencies }) =>
      isStockStepKind(kind) && dependencies.some((key) => lost.has(key)) ? operationKey : [],
    ),
  )
  return ({ operationKey, certainty, conflict, createIntentId }: SupportedState) =>
    waiting.has(operationKey) && certainty === 'none' && !conflict && !createIntentId
}

/** Settled by the operator's own answer, so it is never offered again, though lots may be left. */
const isAnswered = ({ conflict }: SupportedState) =>
  conflict === 'order_left_as_is' || conflict === 'record_kept_as_found'

/** A round whose steps are being accounted for. */
interface OwnRound {
  runId: string
  batchId: string
  plan: EffectsPlan
  states: readonly SupportedState[]
}

/** The lots a round's steps were for and went into, as the batch has them now. */
interface LotsNow {
  /** The lots each split or merged lot went into. */
  successors: ReadonlyMap<string, readonly string[]>
  excluded: ReadonlySet<string>
  choices: Choices
  chainOf: (lotId: string) => ClaimChain | undefined
  /** The claims on all of these lots. */
  chains: readonly ClaimChain[]
  /** Every round that had any of these lots, or a new Part of this round's plan. */
  rounds: readonly Claim[]
}

async function readLotsNow(
  client: PoolClient,
  claims: ClaimsReader,
  run: OwnRound,
): Promise<LotsNow> {
  const { batchId, plan } = run
  const [successors, excludedRows] = await allAnswered([
    lotSuccessors(client, batchId),
    excludedLots(client, batchId),
  ])
  const ownLots = plan.operations.map((line) => line.operationKey)
  const lotIds = withSuccessors(ownLots, successors)
  const keys = new Map([
    ...(successors.size ? await contributionKeys(client, batchId) : []),
    ...plan.operations.map((line) => [line.operationKey, line.contributionKey] as const),
  ])
  const chains = await claims.lots(
    plan.targetId,
    lotIds.flatMap((id) => keys.get(id) ?? []),
  )
  const parts = await claims.parts(
    plan,
    plan.parts.map(({ subjectId }) => subjectId),
  )
  return {
    successors,
    excluded: new Set(excludedRows.map((row) => row.lot_id)),
    choices: await readChoices(client, batchId, lotIds),
    chainOf: (lotId) => chains.get(keys.get(lotId) ?? ''),
    chains: [...chains.values()],
    rounds: [...chains.values(), ...parts.values()].flatMap((chain) => chain.claims as Claim[]),
  }
}

/** The item each of these lots was added as, by any round. */
function stockAdded(plan: EffectsPlan, lots: LotsNow) {
  return plan.operations.flatMap(({ operationKey: lot }) => {
    const added = lots.chainOf(lot)?.live?.state
    return added?.certainty === 'confirmed' && added.remotePks.length === 1
      ? [[lot, added.remotePks[0]!] as const]
      : []
  })
}

/** What each round's plan writes, worked out once for all the steps compared with it. */
function writesByRound(made: MadeDrafts) {
  const known = new Map<string, ReturnType<typeof plannedWrites>>()
  return (claim: Claim) => {
    const writes = known.get(claim.runId) ?? plannedWrites({ ...claim, made })
    known.set(claim.runId, writes)
    return writes
  }
}

/** The records that the drafts of these rounds and of the lots' choices became, in any round. */
async function madeDrafts(
  claims: ClaimsReader,
  { plan }: OwnRound,
  { choices: { companies }, rounds }: LotsNow,
) {
  const chosen = [...companies.values()].flatMap((choice) =>
    choice && 'draft_id' in choice.company ? [choice.company.draft_id] : [],
  )
  const plans = [plan, ...rounds.map((round) => round.plan)]
  const planned = plans.flatMap((item) => planDrafts(item).map(({ draftId }) => draftId))
  const chains = await claims.records(plan, [...new Set([...chosen, ...planned])])
  return new Map(
    [...chains].flatMap(([draft, { live }]) =>
      live?.state.certainty === 'confirmed' && live.state.remotePks.length === 1
        ? [[draft, live.state.remotePks[0]!] as const]
        : [],
    ),
  )
}

/**
 * Whether a later plan has a step with the same operation key, whatever its value, or the same file
 * for the same Part of the batch. A file's key also names where it goes, which may have changed.
 */
export function plansSameStep(
  plan: EffectsPlan,
  state: Pick<SupportedState, 'operationKey' | 'kind'>,
  later: EffectsPlan,
) {
  const { operationKey } = state
  if ([...later.effects, ...later.operations].some((item) => item.operationKey === operationKey)) {
    return true
  }
  const datasheet = datasheetStep(plan, state)
  if (datasheet) {
    return later.manufacturerDatasheets.some(
      (item) =>
        item.partSubjectId === datasheet.partSubjectId &&
        item.document === datasheet.document &&
        item.version.blobDigest === datasheet.version.blobDigest,
    )
  }
  const upload = plan.effects.find(
    (item) => item.kind === 'part_attachment' && item.operationKey === operationKey,
  )
  return later.effects.some(
    (item) =>
      item.kind === 'part_attachment' &&
      item.partSubjectId === upload?.partSubjectId &&
      item.input.blob_sha256 === upload.input.blob_sha256,
  )
}

const stepOf = ({ kind, operationKey }: SupportedState) => ({
  kind: kind as EffectKind,
  operationKey,
})

/** What any of these chains claimed after this round, once for each round. */
function laterClaims(runId: string, chains: readonly ClaimChain[]) {
  const later = new Map(
    chains.flatMap(({ claims }) => {
      const own = claims.findIndex((claim) => claim.runId === runId)
      return claims.slice(own + 1).map((claim) => [claim.runId, claim] as const)
    }),
  )
  return [...later.values()]
}

/**
 * Whether a later plan has the same step. An upload's key also names the Part's spec, which may
 * change, and a datasheet's names its manufacturer part, which InvenTree may have by then.
 */
function plansAgain(plan: EffectsPlan, state: SupportedState, later: Claim['plan']) {
  const { operationKey } = state
  if ([...later.effects, ...later.operations].some((item) => item.operationKey === operationKey)) {
    return true
  }
  const datasheet = datasheetStep(plan, state)
  if (datasheet) {
    const sameFile = (item: ManufacturerDatasheet) =>
      item.partSubjectId === datasheet.partSubjectId &&
      item.document === datasheet.document &&
      item.version.versionId === datasheet.version.versionId

    return later.manufacturerDatasheets.some(sameFile)
  }
  const upload = plan.effects.find(
    (item) => item.kind === 'part_attachment' && item.operationKey === operationKey,
  )
  return Boolean(
    upload &&
    later.effects.some(
      (item) =>
        item.kind === 'part_attachment' &&
        item.partSubjectId === upload.partSubjectId &&
        item.input.version_id === upload.input.version_id,
    ),
  )
}

/**
 * Whether a later round that plans the same change ends it in this one. One that never made it does
 * so only for a lot the step was planned for and by `plansAgain`, since nobody may answer for it there.
 */
// TODO(#1952): even then it ends here, though nobody may answer for it there.
function takesUp(run: OwnRound, state: SupportedState, later: LaterStep) {
  const step = later.claim.states.find((item) => item.operationKey === later.operationKey)
  const isMadeOrOpen = step !== undefined && !neverMade(step)
  return isMadeOrOpen || (later.hasOwnLot && plansAgain(run.plan, state, later.claim.plan))
}

/** A step of a later round that plans the same change. */
interface LaterStep {
  claim: Claim
  operationKey: string
  /** Whether that round has a lot the earlier step was planned for, or what the step makes. */
  hasOwnLot: boolean
}

/**
 * The lots made from a stock file's lot that a later round sends that file for, with the round. What
 * such a lot is split or merged into since counts too: that round answers for it. Each item gets a
 * file of its own, so one half's says nothing of the other's.
 */
export function lotsSentFile(
  plan: Pick<EffectsPlan, 'attachments'>,
  operationKey: string,
  later: readonly { runId: string; plan: Pick<EffectsPlan, 'attachments'> }[],
  successors: LotsNow['successors'],
) {
  const file = plan.attachments.find(
    ({ artifactKey }) => stockAttachmentKey(artifactKey) === operationKey,
  )
  const sent = new Map<string, string>()
  if (!file) {
    return sent
  }
  const made = new Set(withSuccessors([file.stockOperationKey], successors))
  for (const claim of later) {
    const lots = claim.plan.attachments
      .filter((item) => item.blobDigest === file.blobDigest && made.has(item.stockOperationKey))
      .map((item) => item.stockOperationKey)
    withSuccessors(lots, successors).forEach((lot) => sent.set(lot, claim.runId))
  }
  return sent
}

/**
 * The round's own lots that could take a step into another round, those left out included. While
 * nothing says who asked for it, any of its lots can take it along.
 */
function lotsToSend(
  run: OwnRound,
  state: SupportedState,
  lots: LotsNow,
  wanting: Wanting[] | null,
) {
  const own = new Set(run.plan.operations.map(({ operationKey }) => operationKey))
  const askers =
    wanting?.map(({ lotId }) => lotId) ?? everyLotOf(run, state.operationKey, lots.successors)

  // TODO(#1874): a lot split from one of these, or on a new Part made since, may send it too.
  return askers.filter(
    (lotId) => own.has(lotId) && !lots.successors.has(lotId) && !lots.chainOf(lotId)?.live,
  )
}

/** Nothing says when a file was chosen, so a round without it may not have been asked for it. */
const FILES: ReadonlySet<string> = new Set([
  'part_image',
  'datasheet_fill',
  'part_attachment',
  'manufacturer_datasheet',
  'stock_attachment',
])

/** Where a lot that wants a step stands, with the later round that has it, if one does. */
function stepLot(kind: string, item: Wanting, lots: LotsNow, later: Round | undefined): StepLot {
  const isHeld = Boolean(lots.chainOf(item.lotId)?.live)
  if (!isHeld) {
    return lots.excluded.has(item.lotId) ? 'settled' : 'open'
  }
  if (!later) {
    return 'held'
  }
  // A lot made by a split or merge that chose none of this went in without it.
  const isLeftOut =
    !item.hasChoice || (!FILES.has(kind) && !saidSince(item, lots.choices, later.approvedAt))
  return isLeftOut ? 'settled' : 'held'
}

/** What becomes of a step of an order, or of a made-up supplier part (`isOfOrder`). */
interface OrderStep {
  state: SupportedState
  /** The later rounds that planned it again. */
  others: string[]
  again: Again
  /** A lot that isn't excluded can take it into another round. */
  canGoNow: boolean
}

/** Each step of the round's order, by the lots it could be for. */
async function orderSteps(
  claims: ClaimsReader,
  run: OwnRound,
  steps: readonly SupportedState[],
  lots: LotsNow,
): Promise<OrderStep[]> {
  const { plan, runId, states } = run
  const found: OrderStep[] = []
  for (const state of steps) {
    const { operationKey: key, ruledOutBy } = state
    const wanted = { wanted_by: lotsOfOrderStep(plan, key, lots.choices.subjects) }
    if (!neverMade(state)) {
      // The operator kept the record or left the order as it was, which offers nothing more.
      found.push({ state, others: [], again: wanted, canGoNow: false })
      continue
    }
    const own = await ownClaims(claims, plan, state)
    // No lot needs an order's note, but a round that makes the order again is one of its lots'.
    const needed = (state.kind === 'order_note' ? orderCreateKey(plan) : null) ?? key
    const needing = linesNeeding(plan, needed).flatMap(({ operationKey: lotId }) => {
      const chain = lots.chainOf(lotId)
      const retired = lots.successors.has(lotId)
      return chain
        ? [{ chain, retired, excluded: lots.excluded.has(lotId), held: chain.live !== null }]
        : []
    })
    const chains = needing.map(({ chain }) => chain)
    const later = laterClaims(runId, own ? [own, ...chains] : chains)
    const free = own?.live ? [] : needing.filter(({ retired, held }) => !retired && !held)
    const isOver = nothingLeft({
      ruledOutBy,
      lots: standsOnOrder(needing, ruledOutBy),
      onMade: goesOnMade(plan, states, key),
    })
    found.push({
      state,
      others: later
        .filter((claim) => plansSameStep(plan, state, claim.plan))
        .map((claim) => claim.runId),
      again: {
        ...wanted,
        ...(free.length ? { may_prepare_again: true } : {}),
        ...(isOver ? { needs_nobody: true } : {}),
      },
      canGoNow: free.some(({ excluded }) => !excluded),
    })
  }
  return found
}

/** The last of these rounds that came after the one numbered `number`. */
// TODO(#1952): it ends the step here even if it failed too and nobody answers for it there.
function lastAfter(number: bigint, runIds: readonly string[], rounds: ReadonlyMap<string, Round>) {
  return runIds
    .flatMap((id) => rounds.get(id) ?? [])
    .filter((round) => round.number > number)
    .reduce<Round | null>((a, b) => (a && a.number > b.number ? a : b), null)
}

/**
 * For each step a round never made, or whose record the operator kept or left as it was: which lots
 * still want it (`wantedBy`), and the later round approved to make the same change. Without one,
 * also whether a lot that wants it can be prepared again, and whether nobody has anything left to do
 * about it (`nothingLeft`). A step with neither has no way on in the app but to clear the choice.
 * A step of an order goes by every lot it could be for (`orderSteps`).
 */
export async function preparedAgain(
  client: PoolClient,
  reader: Reader,
  run: OwnRound,
  claims: ClaimsReader = claimsReader(client),
): Promise<PreparedAgain> {
  const { runId, plan, states } = run
  const onLineNeverMade = onLinesNeverMade(plan, states)
  const steps = states.filter(
    (state) => neverMade(state) || onLineNeverMade(state) || isAnswered(state),
  )
  if (!steps.length) {
    return {
      ...{ steps: new Map(), made: new Map(), sendable: new Set() },
      ...{ chosenSince: () => false, isAwaited: () => true },
    }
  }
  const lots = await readLotsNow(client, claims, run)
  const drafts = await madeDrafts(claims, run, lots)
  const made = madeBy([run, ...lots.rounds], drafts)
  const planned = { ...run, made }
  const writesOf = writesByRound(made)
  const ofOrder = await orderSteps(
    claims,
    run,
    steps.filter((state) => isOfOrder(plan, state)),
    lots,
  )

  const found: {
    state: SupportedState
    wanting: Wanting[] | null
    /** The other rounds that planned the same change, some of them maybe before this one. */
    others: string[]
    sendable: string[]
  }[] = []
  for (const state of steps.filter((item) => !isOfOrder(plan, item))) {
    const wanting = wantedBy(planned, state.operationKey, lots.choices, lots.successors)
    const own = await ownClaims(claims, plan, state)
    const write = plannedWrite(planned, stepOf(state))
    // Any lot of this round may have taken the step along since, whether or not it wanted it.
    const later = laterClaims(runId, own ? [own, ...lots.chains] : lots.chains)
    const needing = linesNeeding(plan, state.operationKey).flatMap(
      (line) => lots.chainOf(line.operationKey) ?? [],
    )
    const ofOwnLots = new Set(
      laterClaims(runId, own ? [own, ...needing] : needing).map((claim) => claim.runId),
    )
    const isTaken =
      isAnswered(state) ||
      Boolean(own?.live) ||
      besideMadePages(plan, states, state) ||
      later.some((claim) => plansSameStep(plan, state, claim.plan))
    const lotsLeft = isTaken ? [] : lotsToSend(run, state, lots, wanting)
    const sent = lotsSentFile(plan, state.operationKey, later, lots.successors)
    const unsent = wanting?.filter(({ lotId }) => !sent.has(lotId))
    found.push({
      state,
      wanting: unsent?.length ? unsent : wanting,
      others: [
        ...later
          .filter(
            (claim) =>
              write &&
              writesOf(claim).some(
                (one) =>
                  sameChange(write, one) &&
                  takesUp(run, state, {
                    claim,
                    operationKey: one.operationKey,
                    hasOwnLot: ofOwnLots.has(claim.runId),
                  }),
              ),
          )
          .map((claim) => claim.runId),
        ...(unsent && !unsent.length ? sent.values() : []),
      ],
      sendable: lotsLeft.filter(
        (lotId) => (write && wouldSend(write, lotId, lots.choices, made)) ?? true,
      ),
    })
  }

  const holderOf = (lotId: string) => lots.chainOf(lotId)?.live?.runId

  const rounds = await roundsOf(client, reader, [
    runId,
    ...ofOrder.flatMap(({ others }) => others),
    ...found.flatMap(({ others, wanting }) => [
      ...others,
      ...(wanting ?? []).flatMap(({ lotId }) => holderOf(lotId) ?? []),
    ]),
  ])
  const number = rounds.get(runId)!.number

  const laterRound = (lotId: string) => {
    const holder = holderOf(lotId)
    return holder && holder !== runId ? rounds.get(holder) : undefined
  }

  const again = new Map(
    found.map(({ state, others, sendable, wanting }): [string, Again] => {
      const last = lastAfter(number, others, rounds)
      // While nobody is known to want it, no lot is named, though one could take it along.
      const named =
        wanting && !last && sendable.length ? sendable : (wanting ?? []).map((item) => item.lotId)
      const wanted = { wanted_by: [...new Set(named)] }
      if (last) {
        return [state.operationKey, { ...wanted, prepared_again: last.ref }]
      }
      const isOver =
        state.conflict !== 'record_kept_as_found' &&
        nothingLeft({
          ruledOutBy: state.ruledOutBy,
          lots:
            wanting?.map((item) => stepLot(state.kind, item, lots, laterRound(item.lotId))) ?? null,
          onMade: goesOnMade(plan, states, state.operationKey),
        })
      return [
        state.operationKey,
        {
          ...wanted,
          ...(sendable.length ? { may_prepare_again: true } : {}),
          ...(isOver ? { needs_nobody: true } : {}),
        },
      ]
    }),
  )
  for (const { state, others, again: way } of ofOrder) {
    const last = lastAfter(number, others, rounds)
    again.set(
      state.operationKey,
      last ? { wanted_by: way.wanted_by, prepared_again: last.ref } : way,
    )
  }

  const wantedOf = (key: string) => {
    const step = found.find(({ state }) => state.operationKey === key)
    return (
      step?.wanting?.map(({ lotId }) => lotId) ??
      (step ? everyLotOf(run, key, lots.successors) : (again.get(key)?.wanted_by ?? []))
    )
  }

  const wantingOf = new Map(found.map(({ state, wanting }) => [state.operationKey, wanting ?? []]))
  return {
    steps: again,
    made: new Map([...made, ...stockAdded(plan, lots)]),
    sendable: new Set([
      ...found
        .filter((item) => item.sendable.some((lotId) => !lots.excluded.has(lotId)))
        .map(({ state }) => state.operationKey),
      ...ofOrder.filter(({ canGoNow }) => canGoNow).map(({ state }) => state.operationKey),
    ]),
    chosenSince: (key, at) =>
      (wantingOf.get(key) ?? []).some((item) => saidSince(item, lots.choices, at)),
    // `wanted_by` names only some of them once a lot could send the step again.
    isAwaited: (key) =>
      withSuccessors(wantedOf(key), lots.successors).some(
        (id) => !lots.successors.has(id) && !lots.excluded.has(id) && !lots.chainOf(id)?.live,
      ),
  }
}
