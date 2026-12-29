import type { PoolClient } from 'pg'
import {
  isDraftReference,
  type LotRoundDto,
  type MadeRecord,
  type PlannedRoundDto,
  type RoundRefDto,
} from '@invimport/contracts'
import { confirmationTimes, retiredLots } from '#/capture/reads.service.ts'
import {
  claimsReader,
  outcomeOf,
  type Claim,
  type ClaimChain,
  type ClaimsReader,
} from '#/execution/claims.service.ts'
import { sentTimes } from '#/execution/effects/effects-journal.service.ts'
import {
  isEffectsPlan,
  logicalEffectKey,
  type EffectsPlan,
} from '#/execution/effects/effects-plan.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import type { ManufacturerDatasheet } from '#/execution/effects/manufacturer-datasheets.ts'
import { isStockStepKind } from '#/execution/effects/stock-steps.ts'
import { linesNeeding } from '#/execution/effects/needing-lines.ts'
import {
  datasheetStep,
  deletedNeed,
  neverMade,
  rulingStep,
} from '#/execution/effects/state-rules.ts'
import type { ManualConfig } from './authority.service.ts'
import { plannedKeys, type PlannedKey } from './earlier-rounds.service.ts'
import { readableRunIds } from './run-access.service.ts'
import { selectRoundNumbers } from './runs.repository.ts'

type Reader = Pick<ManualConfig, 'actorId' | 'targetContextId'>
type StepKind = NonNullable<LotRoundDto['ruled_out_by']>['kind']

interface Round {
  ref: RoundRefDto
  number: bigint
  approvedAt: Date
}

/** The import rounds of these runs, each run named only when the reader may open it. */
async function roundsOf(client: PoolClient, reader: Reader, runIds: readonly string[]) {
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

function lotRound({ plan, states, state, live, outcome }: Claim, round: Round): LotRoundDto {
  const facts = state && isEffectsPlan(plan) ? stepFacts(plan, states, state) : { outcome }
  const item = state?.remotePks.length === 1 ? { stock_item: state.remotePks[0] } : {}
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
  return new Map(
    last.flatMap(([key, claim]) => {
      const round = rounds.get(claim.runId)
      return round ? [[key, lotRound(claim, round)] as const] : []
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
  const keys = new Set(
    isEffectsPlan(plan) ? plannedKeys(plan).map(({ operationKey }) => operationKey) : [],
  )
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
      for (const { key, operationKey } of isEffectsPlan(plan) ? plannedKeys(plan) : []) {
        const state = states.find((item) => item.operationKey === operationKey)
        if (!round || !state || !isEffectsPlan(plan)) {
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
      claimed_by: chain.live && round ? lotRound(chain.live, round) : null,
      steps: stepsOf(lot.id, chain),
    }
  })
}

/** The records a plan makes with a new Part, by the step that makes each. */
function stepsOfPart(
  plan: EffectsPlan,
  subjectId: string,
): { key: string; record: Omit<MadeRecord, 'round'> }[] {
  const spec = plan.parts.find((part) => part.subjectId === subjectId)?.spec
  const own = { subject_id: subjectId }
  return [
    { key: logicalEffectKey(subjectId, 'create_part'), record: { ...own, kind: 'part' } },
    {
      key: logicalEffectKey(subjectId, 'manufacturer'),
      record: { ...own, kind: 'manufacturer_part' },
    },
    { key: logicalEffectKey(subjectId, 'supplier'), record: { ...own, kind: 'supplier_part' } },
    ...(spec?.parameters ?? []).map(({ template: reference }) => {
      const template = isDraftReference(reference) ? reference.draft_id : reference.pk
      return {
        key: logicalEffectKey(subjectId, 'parameter', template),
        record: { ...own, kind: 'parameter' as const, template },
      }
    }),
  ]
}

/** What its round did with a new record, once InvenTree may have it. */
function recordRound(state: SupportedState, { ref }: Round): MadeRecord['round'] | null {
  // InvenTree deletes what a Part has with it.
  const outcome = state.parentDeleted ? 'gone' : outcomeOf(state)
  if (outcome === 'waiting' || outcome === 'not_made') {
    return null
  }
  return { ...ref, outcome, ...(state.remotePks.length === 1 ? { pk: state.remotePks[0] } : {}) }
}

/**
 * The new records of a batch that a round made, or may have. A round claims a draft or a new Part,
 * and what it makes with that Part goes by the Part's claim, as preparing the batch again reads it.
 */
export async function batchMadeRecords(
  client: PoolClient,
  config: Reader & Pick<ManualConfig, 'targetId'>,
  sourceId: string,
  { partIds, draftIds }: { partIds: readonly string[]; draftIds: readonly string[] },
  reader: ClaimsReader = claimsReader(client),
): Promise<MadeRecord[]> {
  const source = { targetId: config.targetId, originalSourceKey: sourceId }
  const parts = await reader.parts(source, partIds)
  const drafts = await reader.records(source, draftIds)
  const live = [...parts.values(), ...drafts.values()].flatMap((chain) => chain.live ?? [])
  if (!live.length) {
    return []
  }
  const rounds = await roundsOf(
    client,
    config,
    live.map(({ runId }) => runId),
  )

  const madeBy = (
    { runId, states }: Claim,
    steps: { key: string; record: Omit<MadeRecord, 'round'> }[],
  ) =>
    steps.flatMap(({ key, record }) => {
      const state = states.find((item) => item.operationKey === key)
      const round = rounds.get(runId)
      const made = state && round && recordRound(state, round)
      return made ? [{ ...record, round: made }] : []
    })

  return [
    ...[...parts].flatMap(([subjectId, { live: claim }]) =>
      claim && isEffectsPlan(claim.plan) ? madeBy(claim, stepsOfPart(claim.plan, subjectId)) : [],
    ),
    ...[...drafts].flatMap(([draftId, { live: claim }]) =>
      claim
        ? madeBy(claim, [
            { key: claim.operationKey, record: { kind: 'draft', subject_id: draftId } },
          ])
        : [],
    ),
  ]
}

/** Steps that make a new Part or part of one, so they can go again only if it was never made. */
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

/**
 * Whether a later plan has the same step. An upload's key also names the Part's spec, which may
 * change, and a datasheet's names its manufacturer part, which InvenTree may have by then.
 */
function plansAgain(plan: EffectsPlan, state: SupportedState, later: Claim['plan']) {
  const { operationKey } = state
  if (!isEffectsPlan(later)) {
    return false
  }
  if ([...later.effects, ...later.operations].some((item) => item.operationKey === operationKey)) {
    return true
  }
  const datasheet = datasheetStep(plan, state)
  if (datasheet) {
    const sameFile = (item: ManufacturerDatasheet) =>
      item.partSubjectId === datasheet.partSubjectId &&
      item.document === datasheet.document &&
      item.version.versionId === datasheet.version.versionId

    return later.manufacturerDatasheets?.some(sameFile) ?? false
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

export type Again = { may_prepare_again?: true; prepared_again?: RoundRefDto }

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

/**
 * For each step a round never made: the later round approved to make it, or that a lot which needs
 * it can be prepared again. A step with neither has no other way on in the app: its Part was made,
 * its lots are in InvenTree, or a later round left it out.
 */
export async function preparedAgain(
  client: PoolClient,
  reader: Reader,
  run: { runId: string; batchId: string; plan: EffectsPlan; states: readonly SupportedState[] },
): Promise<Map<string, Again>> {
  const { runId, batchId, plan } = run
  const onLineNeverMade = onLinesNeverMade(plan, run.states)
  const over = run.states.filter((state) => neverMade(state) || onLineNeverMade(state))
  if (!over.length) {
    return new Map()
  }
  const claims = claimsReader(client)
  const lots = await claims.lots(
    plan.targetId,
    plan.operations.map((line) => line.contributionKey),
  )
  const retired = new Set((await retiredLots(client, batchId)).map((row) => row.lot_id))

  const after = ({ claims: all }: ClaimChain) =>
    all.slice(all.findIndex((claim) => claim.runId === runId) + 1)

  const found: { state: SupportedState; later: string[]; may: boolean }[] = []
  for (const state of over) {
    const own = await ownClaims(claims, plan, state)
    const needing = linesNeeding(plan, state.operationKey).flatMap((line) => {
      const chain = lots.get(line.contributionKey)
      return chain ? [{ chain, retired: retired.has(line.operationKey) }] : []
    })
    const later = [...(own ? [own] : []), ...needing.map(({ chain }) => chain)]
      .flatMap(after)
      .filter((claim) => plansAgain(plan, state, claim.plan))
      .map((claim) => claim.runId)
    const may =
      !own?.live &&
      !besideMadePages(plan, run.states, state) &&
      needing.some((lot) => !lot.retired && !lot.chain.live)
    found.push({ state, later, may })
  }

  const rounds = await roundsOf(
    client,
    reader,
    found.flatMap(({ later }) => later),
  )
  return new Map(
    found.map(({ state, later, may }): [string, Again] => {
      const last = later
        .flatMap((id) => rounds.get(id) ?? [])
        .reduce<Round | null>((a, b) => (a && a.number > b.number ? a : b), null)
      if (last) {
        return [state.operationKey, { prepared_again: last.ref }]
      }
      return [state.operationKey, may ? { may_prepare_again: true } : {}]
    }),
  )
}
