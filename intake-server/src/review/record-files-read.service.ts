import type { PoolClient } from 'pg'
import type { ManualRunDto } from '@invimport/contracts'
import type { SupportedState } from '#/execution/effects/effects-state.service.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import { roundFiles } from '#/execution/record-files/due-files.service.ts'
import { latestRequest } from '#/execution/record-files/record-file-requests.service.ts'
import type { ManualConfig } from './authority.service.ts'
import { isWriterWait } from './runner/dispatch-wait.ts'

type RecordFilesDto = NonNullable<ManualRunDto['record_files']>

interface Round {
  runId: string
  plan: EffectsPlan
  states: readonly SupportedState[]
  /** The round's latest dispatch, if it was ever started. */
  dispatch: { state: string; sequence: bigint } | undefined
  cancelled: boolean
}

/** What became of a round's provenance files; undefined for a plan without them. */
export async function recordFilesRead(
  client: PoolClient,
  config: ManualConfig,
  { runId, plan, states, dispatch, cancelled }: Round,
): Promise<RecordFilesDto | undefined> {
  if (!plan.recordFiles) {
    return undefined
  }
  const { settled, files } = await roundFiles(client, runId, plan, states)
  const request = await latestRequest(client, runId)
  const open = request !== null && request.state !== 'ended'
  const unattached = files.flatMap(({ recordModel: model, recordPk: pk, reason }) =>
    reason ? [{ model, pk, reason }] : [],
  )
  const owed = files.some((file) => !file.over)
  // Loading the run checked that the plan's deployment is as it was when it was approved.
  const here = config.deploymentId === plan.deploymentId

  const ends = (): Pick<RecordFilesDto, 'state' | 'ended'> => {
    const inactive = dispatch && !['queued', 'running'].includes(dispatch.state)
    if (!inactive || !settled) {
      return { state: 'waiting', ended: null }
    }
    // Before an open request, which only the deployment that left it takes up.
    if (config.deploymentId && owed && !here) {
      return { state: 'ended', ended: 'unavailable' }
    }
    if (open) {
      return {
        state: request.stopRequested
          ? 'stopping'
          : request.state === 'sending'
            ? 'sending'
            : 'queued',
        ended: null,
      }
    }
    if (request && request.dispatchSequence >= dispatch.sequence) {
      return { state: 'ended', ended: request.endCode }
    }
    // The runner asks for the files itself after each dispatch, but never for a cancelled round.
    return cancelled ? { state: 'ended', ended: 'cancelled' } : { state: 'queued', ended: null }
  }

  const { state, ended } = ends()
  const wait = open && state === 'queued' ? request.waitCode : null
  return {
    state,
    ended,
    ...(isWriterWait(wait) ? { waiting_on: wait } : {}),
    total: files.length,
    attached: files.length - unattached.length,
    unattached,
    can_attach: state === 'ended' && owed && here,
    // A stop doesn't cover a step resumed since, whose files can be stopped as well.
    can_stop:
      state !== 'ended' &&
      (open
        ? !request.stopRequested || request.dispatchSequence < dispatch!.sequence
        : state === 'queued'),
  }
}
