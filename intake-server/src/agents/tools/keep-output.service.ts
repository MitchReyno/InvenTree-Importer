import { isDeepStrictEqual } from 'node:util'
import type { PoolClient } from 'pg'
import {
  applyOutputPatch,
  type OutputPatchDto,
  type SessionKeepOutputArgsDto,
  type StageProposalDto,
  type ValidationIssue,
} from '@invimport/contracts'
import { changedObservation } from '#/capture/reads.service.ts'
import { currentCopy, keptFrom, type KeptFrom } from '#/processing/kept-outputs.service.ts'
import { identitySources, wasIdentitySource } from '#/processing/match/modes.service.ts'
import { unseal } from '#/processing/model.ts'
import { proposalJobId, proposalSealedValue } from '#/processing/reads.service.ts'
import type { SessionPrincipal } from './capability.service.ts'
import { requireCurrentSources, type ReliedSources } from './current-reliance.service.ts'
import { refuseChangedIdentity } from './lot-identity.service.ts'
import { refuse, ToolRefusal } from './refusal.ts'

type KeepableOutput = Extract<StageProposalDto, { schema_version: 'research/1' | 'images/1' }>

const MAX_REASON = 160

function refuseKeep(path: string, rule: string, reason: string): never {
  throw new ToolRefusal('validation_failed', reason, [{ path, rule, reason }])
}

function refuseNotOwn(): never {
  refuseKeep(
    '/proposal_id',
    'not_allowed',
    'Keep only a research/1 or images/1 this session’s work on the lot published, by its ID.',
  )
}

/** The lot a group's session acts as: the one whose job published the output. */
export async function outputLot(
  client: PoolClient,
  principal: SessionPrincipal,
  proposalId: string,
) {
  if (!principal.group) {
    return undefined
  }
  const jobId = (await proposalJobId(client, proposalId))[0]?.jobId
  return principal.lots?.find((member) => member.jobId === jobId)?.lotId ?? refuseNotOwn()
}

async function earlierOutput(client: PoolClient, principal: SessionPrincipal, proposalId: string) {
  if ((await proposalJobId(client, proposalId))[0]?.jobId !== principal.jobId) {
    refuseNotOwn()
  }
  const row = (await proposalSealedValue(client, proposalId)).rows[0] ?? refuseNotOwn()
  const output = unseal(row.value_bytes, row.value_digest) as StageProposalDto
  if (output.schema_version !== 'research/1' && output.schema_version !== 'images/1') {
    refuseNotOwn()
  }
  return output as KeepableOutput
}

/**
 * What the output relied on, with the parts of the lot's identity it cited replaced by those the
 * identity has now. Anything else it relied on stays as cited.
 */
export async function movedReliance(client: PoolClient, lotId: string, sources: ReliedSources) {
  const now = await identitySources(client, lotId)
  const rest: ReliedSources = []
  for (const source of sources) {
    const ofIdentity =
      source.kind === 'proposal' &&
      (now.includes(source.proposal_id) ||
        (await wasIdentitySource(client, lotId, source.proposal_id)))
    if (!ofIdentity) {
      rest.push(source)
    }
  }
  if (rest.length === sources.length) {
    return sources
  }
  return [...now.map((id) => ({ kind: 'proposal' as const, proposal_id: id })), ...rest]
}

async function isCurrent(client: PoolClient, source: ReliedSources[number]) {
  try {
    await requireCurrentSources(client, [source])
    return true
  } catch (error) {
    if (error instanceof ToolRefusal) {
      return false
    }
    throw error
  }
}

/** What a source that is no longer current was, and is now where that can be said in a word. */
async function movedSource(client: PoolClient, source: ReliedSources[number]) {
  switch (source.kind) {
    case 'evidence_observation': {
      const { evidence_observation_id: id, revision } = source
      const now = (await changedObservation(client, [id], [revision])).rows[0]?.now
      return `observation ${id} at revision ${revision}, ${now ? `now ${now}` : 'which is no longer active'}`
    }
    case 'observation_set':
      return `lot ${source.lot_id}'s observation set at version ${source.version}, which has moved on`
    case 'proposal':
      return `proposal ${source.proposal_id}, which is no longer current`
    case 'note':
      return `note ${source.note_id}, which was replaced`
    case 'media_version':
    case 'inbox_item':
      return `a ${source.kind}, which is no longer current`
  }
}

/** Refuses a reliance taken from the earlier output when a source of it changed, naming the first. */
async function requireStillRelied(client: PoolClient, proposalId: string, sources: ReliedSources) {
  for (const source of sources) {
    if (!(await isCurrent(client, source))) {
      refuse(
        'stale',
        `Output ${proposalId} relied on ${await movedSource(client, source)}. If it still holds, call keep_output with relies_on citing what is current; otherwise patch what changed.`,
      )
    }
  }
}

function patched(output: KeepableOutput, patch: OutputPatchDto) {
  const result = applyOutputPatch(output, patch)
  if (result.ok) {
    return result.value as KeepableOutput
  }
  refuseKeep(
    `/patch/${result.operation}/path`,
    result.refusal,
    result.refusal === 'patch_path_protected'
      ? `Patch operation ${result.operation} names a member a patch can’t change; give relies_on as its own argument.`
      : `Patch operation ${result.operation} names a place the earlier output doesn’t have.`,
  )
}

/** The last operation of a patch that touched a place in the output, or something in or around it. */
export function operationTouching(patch: OutputPatchDto, pointer: string) {
  const at = pointer.split('/').slice(2)
  return patch.findLastIndex(({ path }) =>
    path.slice(0, at.length).every((segment, index) => String(segment) === at[index]),
  )
}

/** Publishes a kept value, naming in each issue of a refusal the patch operation behind it. */
export async function namingOperations<T>(patch: OutputPatchDto, publish: () => Promise<T>) {
  try {
    return await publish()
  } catch (error) {
    if (!(error instanceof ToolRefusal) || !patch.length) {
      throw error
    }
    const { code, message } = error
    throw new ToolRefusal(code, message, () => named(patch, error.listIssues()))
  }
}

function named(patch: OutputPatchDto, issues: ValidationIssue[] | undefined) {
  return issues?.map((issue) => {
    const operation = operationTouching(patch, issue.path)
    const suffix = operation < 0 ? '' : ` (patch operation ${operation})`
    return { ...issue, reason: issue.reason.slice(0, MAX_REASON - suffix.length) + suffix }
  })
}

/** The current copy a plain keep returns; none when the call restates a reliance it doesn't have. */
async function heldCopy(
  client: PoolClient,
  jobId: string,
  earlier: KeepableOutput,
  { proposal_id: proposalId, relies_on }: SessionKeepOutputArgsDto,
) {
  const held = await currentCopy(client, { proposalId, jobId, lotId: earlier.subject_id })
  if (!held || !relies_on) {
    return held
  }
  const { value_bytes, value_digest } = (await proposalSealedValue(client, held.id)).rows[0]!
  const has = (unseal(value_bytes, value_digest) as KeepableOutput).relies_on
  return isDeepStrictEqual(has, relies_on) ? held : undefined
}

export type PreparedKeep =
  { held: { id: string; kept_from?: string } } | { value: KeepableOutput; kept: KeptFrom }

/**
 * The value a keep publishes: the earlier output with its patch applied and its reliance moved to
 * the lot's identity now, or as the call restates it. A whole output already current is `held`
 * instead. The caller publishes the value under every check its own tool makes.
 */
export async function prepareKeep(
  client: PoolClient,
  principal: SessionPrincipal,
  call: SessionKeepOutputArgsDto,
): Promise<PreparedKeep> {
  const earlier = await earlierOutput(client, principal, call.proposal_id)
  await refuseChangedIdentity(client, principal, 'keeping an output')
  const patch = call.patch ?? []
  const held = patch.length ? undefined : await heldCopy(client, principal.jobId, earlier, call)
  if (held) {
    return { held: { id: held.id, ...(held.kept_from ? { kept_from: held.kept_from } : {}) } }
  }
  const value = patched(earlier, patch)
  let relies_on = call.relies_on
  if (!relies_on) {
    const { fields, values } = earlier.relies_on
    const sources = await movedReliance(client, earlier.subject_id, earlier.relies_on.sources)
    if (!sources.length) {
      // An identity the operator gave has no proposal to cite.
      refuseKeep(
        '/relies_on',
        'required',
        'This output relied only on an identity the operator has replaced. Give relies_on with what it rests on now.',
      )
    }
    await requireStillRelied(client, call.proposal_id, sources)
    relies_on = { fields, sources, ...(values ? { values } : {}) }
  }
  return { value: { ...value, relies_on }, kept: keptFrom(call.proposal_id, patch) }
}
