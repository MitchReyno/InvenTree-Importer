import type { PoolClient } from 'pg'
import type { CaptureSnapshotDto, ProcessingBlockerDto } from '@invimport/contracts'
import type { CaptureBinding } from '#/capture/model.ts'
import { readMediaInputScopeResults, type MediaInputs } from '#/media/inputs.service.ts'
import { lockMediaInputScopes, type LockedMediaInputs } from '#/media/locked-inputs.service.ts'
import { fail, processingSubjectScope } from './model.ts'

export type ProcessingMediaAvailability =
  | { available: true; inputs: MediaInputs }
  | {
      available: false
      blockedCode: Extract<ProcessingBlockerDto, 'media_not_ready' | 'media_input_capacity'>
      /** Whether the lot's Part also has a selected attachment. */
      partAttachment?: true
    }

/** Every scope is captured before a Processing lane/job/question lock. Empty scopes also pin. */
export async function reserveProcessingMedia(
  client: PoolClient,
  binding: CaptureBinding,
  snapshot: CaptureSnapshotDto,
  subjectIds: readonly string[],
): Promise<ReadonlyMap<string, LockedMediaInputs>> {
  const uniqueSubjects = [...new Set(subjectIds)].sort()
  const scopes = uniqueSubjects.map((subjectId) => processingSubjectScope(snapshot, subjectId))
  // TODO(#1672): one lot over the media limit refuses the media of every lot asked for with it.
  const handles = await lockMediaInputScopes(client, binding, snapshot.id, scopes)
  return new Map(uniqueSubjects.map((subjectId, index) => [subjectId, handles[index]]))
}

/** One authorized snapshot, with known unavailability classified independently for each closure. */
export async function readProcessingMediaScopes(
  client: PoolClient,
  binding: CaptureBinding,
  snapshot: CaptureSnapshotDto,
  subjectIds: readonly string[],
): Promise<ReadonlyMap<string, ProcessingMediaAvailability>> {
  const uniqueSubjects = [...new Set(subjectIds)].sort()
  const scopes = uniqueSubjects.map((subjectId) => processingSubjectScope(snapshot, subjectId))
  const results = await readMediaInputScopeResults(client, binding, snapshot.id, scopes)
  return new Map(
    uniqueSubjects.map((subjectId, index) => {
      const result = results[index]
      const availability: ProcessingMediaAvailability =
        result.kind === 'ready'
          ? { available: true, inputs: result.inputs }
          : {
              available: false,
              blockedCode: result.code,
              partAttachment: result.partAttachment,
            }
      return [subjectId, availability]
    }),
  )
}

export function reservedMediaFor(
  reservations: ReadonlyMap<string, LockedMediaInputs>,
  subjectId: string,
): LockedMediaInputs {
  return reservations.get(subjectId) ?? fail('processing_media_reservation_missing')
}

export function processingMediaFor(
  scopes: ReadonlyMap<string, ProcessingMediaAvailability>,
  subjectId: string,
): ProcessingMediaAvailability {
  return scopes.get(subjectId) ?? fail('processing_media_scope_missing')
}
