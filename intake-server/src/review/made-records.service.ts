import type { PoolClient } from 'pg'
import {
  defaultLocationDraft,
  supplierDrafts,
  templateOf,
  type CaptureSnapshotDto,
  type MadeRecord,
  type SupplierDraftRecord,
} from '@invimport/contracts'
import {
  claimsReader,
  outcomeOf,
  type Claim,
  type ClaimsReader,
} from '#/execution/claims.service.ts'
import { storedText } from '#/inventory/stored-text.ts'
import { catalogueSpecDigest } from '#/execution/effects/catalogue-plan.ts'
import {
  isEffectsPlan,
  logicalEffectKey,
  recordSpecDigest,
  type EffectsPlan,
} from '#/execution/effects/effects-plan.ts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import type { RecordClaimRow } from '#/execution/claims.repository.ts'
import type { ManualConfig } from './authority.service.ts'
import { plannedRecord } from './catalogue-material.ts'
import { locationSpec, type LocationDraft } from './model.ts'
import { roundsOf, type Reader, type Round } from './round-outcomes.service.ts'

type Named = Omit<MadeRecord, 'round'>

/** The records a plan makes with a new Part, by the step that makes each. */
function stepsOfPart(plan: EffectsPlan, subjectId: string): { key: string; record: Named }[] {
  const approved = plan.parts.find((part) => part.subjectId === subjectId)?.spec

  const step = (record: Pick<Named, 'kind' | 'template'>, ...key: [string, string?]) => ({
    key: logicalEffectKey(subjectId, ...key),
    record: { ...record, subject_id: subjectId, approved },
  })

  return [
    step({ kind: 'part' }, 'create_part'),
    step({ kind: 'manufacturer_part' }, 'manufacturer'),
    step({ kind: 'supplier_part' }, 'supplier'),
    ...(approved?.parameters ?? []).map((parameter) => {
      const template = templateOf(parameter)
      return step({ kind: 'parameter', template }, 'parameter', template)
    }),
  ]
}

/** What its round did with a new record, once InvenTree may have it. */
function recordRound(state: SupportedState, { ref }: Round): MadeRecord['round'] | null {
  // InvenTree deletes what a Part has with it.
  // TODO(#1566): a deletion only a later round found isn't known here.
  const outcome = state.parentDeleted ? 'gone' : outcomeOf(state)
  if (outcome === 'waiting' || outcome === 'not_made') {
    return null
  }
  return { ...ref, outcome, ...(state.remotePks.length === 1 ? { pk: state.remotePks[0] } : {}) }
}

/** A draft as it is now: its name, and whether a plan made with it would hold the same. */
interface DraftNow {
  name: string | null
  same: (claim: Claim<RecordClaimRow>) => boolean
}

const digested = (digest: string) => (claim: Claim<RecordClaimRow>) =>
  claim.row.specDigest.toString('hex') === digest

function locationNow(value: LocationDraft): DraftNow {
  const spec = locationSpec(value)
  return { name: spec.name, same: digested(recordSpecDigest(spec)) }
}

/** A supplier's digest holds its logo's file, so the logo is compared by the version it names. */
function supplierNow({ draft_id: draftId, value }: SupplierDraftRecord): DraftNow {
  const { also_manufacturer: isManufacturer, logo } = value
  const name = storedText(value.name)
  const description = storedText(value.description)
  return {
    name,
    same: ({ plan }) => {
      const made = isEffectsPlan(plan)
        ? plan.companies?.find((company) => company.draftId === draftId)?.spec
        : undefined
      return (
        made !== undefined &&
        made.name === name &&
        made.description === description &&
        made.isManufacturer === isManufacturer &&
        (made.logo?.versionId ?? null) === (logo?.version_id ?? null)
      )
    },
  }
}

/** Each draft Records can list, as a plan would hold it now. */
function draftsOf(snapshot: CaptureSnapshotDto): Map<string, DraftNow> {
  const location = defaultLocationDraft(snapshot)
  const drafts = (snapshot.catalogue_drafts ?? []).map((draft) => {
    const { draftId, spec } = plannedRecord(draft)
    const name = 'name' in spec ? spec.name : null
    return [draftId, { name, same: digested(catalogueSpecDigest(spec)) }] as const
  })
  return new Map<string, DraftNow>([
    ...drafts,
    ...supplierDrafts(snapshot).map((draft) => [draft.draft_id, supplierNow(draft)] as const),
    ...(location ? [[location.draftId, locationNow(location.value)] as const] : []),
  ])
}

/** How a draft differs from what its round made of it, as preparing the batch again compares them. */
function draftChange(claim: Claim<RecordClaimRow>, now: DraftNow) {
  const { row, plan } = claim
  if (now.same(claim)) {
    return {}
  }
  const bindings = isEffectsPlan(plan)
    ? [...(plan.catalogue ?? []), ...(plan.companies ?? []), ...(plan.locations ?? [])]
    : []
  const approved = bindings.find((binding) => binding.draftId === row.draftId)?.spec
  const name = approved && 'name' in approved ? approved.name : null
  return {
    changed_since: true as const,
    ...(name !== null && name !== now.name ? { made_as: name } : {}),
  }
}

/**
 * The new records of a batch that a round made, or may have. A round claims a draft or a new Part,
 * and what it makes with that Part goes by the Part's claim, as preparing the batch again reads it.
 */
export async function batchMadeRecords(
  client: PoolClient,
  config: Reader & Pick<ManualConfig, 'targetId'>,
  snapshot: CaptureSnapshotDto,
  reader: ClaimsReader = claimsReader(client),
): Promise<MadeRecord[]> {
  const source = { targetId: config.targetId, originalSourceKey: snapshot.source_id }
  const newParts = snapshot.parts.flatMap(({ choice, id }) =>
    choice.mode === 'create' ? [id] : [],
  )
  const listed = draftsOf(snapshot)
  const parts = await reader.parts(source, newParts)
  const drafts = await reader.records(source, [...listed.keys()])
  const live = [...parts.values(), ...drafts.values()].flatMap((chain) => chain.live ?? [])
  if (!live.length) {
    return []
  }
  const rounds = await roundsOf(
    client,
    config,
    live.map(({ runId }) => runId),
  )

  const madeBy = ({ runId, states }: Claim, key: string) => {
    const state = states.find((item) => item.operationKey === key)
    const round = rounds.get(runId)
    return state && round ? recordRound(state, round) : null
  }

  const ofParts = [...parts].flatMap(([subjectId, { live: claim }]) =>
    (claim && isEffectsPlan(claim.plan) ? stepsOfPart(claim.plan, subjectId) : []).flatMap(
      ({ key, record }) => {
        const round = madeBy(claim!, key)
        return round ? [{ ...record, round }] : []
      },
    ),
  )
  const ofDrafts = [...drafts].flatMap(([draftId, { live: claim }]): MadeRecord[] => {
    const round = claim && madeBy(claim, claim.operationKey)
    if (!round) {
      return []
    }
    // A later round never uses one that was kept, changed or not.
    const change = round.outcome === 'made' ? draftChange(claim, listed.get(draftId)!) : {}
    return [{ kind: 'draft', subject_id: draftId, round: { ...round, ...change } }]
  })
  return [...ofParts, ...ofDrafts]
}
