import type { PoolClient } from 'pg'
import {
  CatalogueDraftError,
  checkCatalogueDrafts,
  draftDependants,
  partSpecDraftIds,
  planCatalogueDraftUpdate,
  validate,
  type CaptureCatalogueDraftRecordDto,
  type CaptureObservationDto,
  type CapturePartSpecDto,
  type CatalogueDraftChangeDto,
  type CatalogueDraftDto,
} from '@invimport/contracts'
import {
  insertCatalogueDraft,
  insertCatalogueDraftIdentity,
  selectCatalogueDraftHeads,
} from './catalogue-drafts.repository.ts'
import { fail } from './model.ts'

type DraftHead = CaptureCatalogueDraftRecordDto & { retired: boolean }

async function readHeads(client: PoolClient, batchId: string): Promise<DraftHead[]> {
  const rows = await selectCatalogueDraftHeads(client, batchId)
  return rows.map((row) => {
    const record = {
      draft_id: row.draftId,
      kind: row.kind,
      value: row.value,
      version: row.version.toString(),
      actor_id: row.actorId,
      created_at: row.createdAt.toISOString(),
    }
    validate('CaptureCatalogueDraftRecord', record)
    return { ...(record as CaptureCatalogueDraftRecordDto), retired: row.retired }
  })
}

/** Active catalogue drafts in stable draft-ID order. */
export async function readCatalogueDrafts(
  client: PoolClient,
  batchId: string,
): Promise<CaptureCatalogueDraftRecordDto[]> {
  return (await readHeads(client, batchId))
    .filter((head) => !head.retired)
    .map(({ retired: _retired, ...record }) => record)
}

export interface CatalogueDraftOwner {
  batchId: string
  actorId: string
  targetContextId: string
}

export interface CatalogueDraftState {
  observations: readonly CaptureObservationDto[]
  /** Every Part spec, so a draft a Part still names cannot be retired. */
  specs: readonly CapturePartSpecDto[]
  /** The drafts chosen as the maker of a manufacturer part to add to an existing Part. */
  companyPartDraftIds: readonly string[]
  /** The batch's supplier drafts' names, which a manufacturer draft can't share. */
  supplierNames: readonly string[]
}

function refuse(error: unknown): never {
  if (error instanceof CatalogueDraftError) {
    const conflict = ['catalogue_draft_changed', 'catalogue_draft_in_use'].includes(error.code)
    fail(error.code, conflict ? 409 : 422, error.fields)
  }
  throw error
}

async function retain(
  client: PoolClient,
  owner: CatalogueDraftOwner,
  draft: Pick<CatalogueDraftDto, 'draft_id' | 'kind' | 'value'>,
  version: string,
  retired: boolean,
) {
  await insertCatalogueDraft(client, {
    batchId: owner.batchId,
    draftId: draft.draft_id,
    kind: draft.kind,
    version: BigInt(version),
    value: draft.value,
    retired,
    actorId: owner.actorId,
  })
}

/**
 * Creates, updates or retires drafts at `version`. Every change is checked against the whole
 * active set as it would stand; an update or retire made from an earlier read is refused, never
 * applied over a newer value.
 */
export async function applyCatalogueDraftChange(
  client: PoolClient,
  owner: CatalogueDraftOwner,
  change: CatalogueDraftChangeDto,
  state: CatalogueDraftState,
  version: string,
) {
  const heads = await readHeads(client, owner.batchId)
  const active = heads.filter((head) => !head.retired)

  const check = (next: readonly (CaptureCatalogueDraftRecordDto | CatalogueDraftDto)[]) => {
    try {
      checkCatalogueDrafts(next, owner.targetContextId, state.observations, state.supplierNames)
    } catch (error) {
      refuse(error)
    }
  }

  if (change.op === 'create') {
    const ids = new Set(heads.map((head) => head.draft_id))
    for (const draft of change.drafts) {
      // An identity is used once, retired or not, so a retired draft is never revived.
      if (ids.has(draft.draft_id)) {
        fail('catalogue_draft_exists', 409)
      }
      ids.add(draft.draft_id)
    }
    check([...active, ...change.drafts])
    for (const draft of change.drafts) {
      await insertCatalogueDraftIdentity(client, {
        batchId: owner.batchId,
        draftId: draft.draft_id,
        kind: draft.kind,
        actorId: owner.actorId,
      })
      await retain(client, owner, draft, version, false)
    }
    return
  }

  const head = active.find((item) => item.draft_id === change.draft_id)
  if (!head) {
    fail('catalogue_draft_not_found', 404)
  }

  if (change.op === 'update') {
    if (change.update.kind !== head.kind) {
      fail('catalogue_draft_kind_changed', 409)
    }
    let plan
    try {
      plan = planCatalogueDraftUpdate(head.value, change.update)
    } catch (error) {
      refuse(error)
    }
    if ('changed' in plan) {
      fail('catalogue_draft_changed', 409, plan.changed)
    }
    if (plan.write === null) {
      return
    }
    const updated = { ...head, value: plan.write } as CaptureCatalogueDraftRecordDto
    check(active.map((item) => (item.draft_id === head.draft_id ? updated : item)))
    await retain(client, owner, updated, version, false)
    return
  }

  if (change.base !== head.version) {
    fail('catalogue_draft_changed', 409)
  }
  const named =
    state.companyPartDraftIds.includes(head.draft_id) ||
    state.specs.some((spec) => partSpecDraftIds(spec).includes(head.draft_id))
  if (named || draftDependants(active, head.draft_id).length) {
    fail('catalogue_draft_in_use', 409)
  }
  await retain(client, owner, head, version, true)
}
