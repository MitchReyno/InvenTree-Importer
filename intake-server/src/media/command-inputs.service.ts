import type { PoolClient } from 'pg'

import { captureInTransaction } from '#/capture/capture.service.ts'
import { fail, type CaptureBinding } from '#/capture/model.ts'

import { canonicalMedia } from './encoding.service.ts'
import { selectPinnedVersionFacts } from './evidence.repository.ts'
import { decodeMediaInputs, type MediaInputs } from './inputs.service.ts'
import { selectCommandBinding, selectCommandPins } from './pins.repository.ts'
import { decodeMediaRecipe } from './projection.ts'
import { prepareMediaTransaction } from './transaction.ts'

/** Exact immutable pin representation shared by command creation and retained verification. */
export function mediaPinSet(inputs: MediaInputs) {
  return inputs.versions
    .map((version) => ({
      version_id: version.versionId,
      blob_digest: version.digest,
      batch_id: inputs.batchId,
    }))
    .sort((left, right) => left.version_id.localeCompare(right.version_id))
}

async function verifyPinnedVersions(client: PoolClient, inputs: MediaInputs) {
  if (inputs.versions.length === 0) {
    return
  }
  const facts = await selectPinnedVersionFacts(
    client,
    inputs.batchId,
    inputs.versions.map((version) => version.versionId),
  )
  const retainedVersions = facts.map((version) => ({
    versionId: version.versionId,
    evidenceId: version.evidenceId,
    kind: version.kind,
    digest: version.digest.toString('hex'),
    byteSize: version.byteSize,
    mediaType: version.mediaType,
    recipe: decodeMediaRecipe(version.recipeBytes, version.recipeDigest),
  }))
  if (canonicalMedia(retainedVersions) !== canonicalMedia(inputs.versions)) {
    fail('media_command_binding_corrupt', 409)
  }
}

/** Read-only historical authority; missing bindings are refused, never repaired or manufactured. */
export async function readCommandMediaInputs(
  client: PoolClient,
  binding: CaptureBinding,
  batchId: string,
  commandId: string,
): Promise<MediaInputs> {
  await prepareMediaTransaction(client)
  const capture = await captureInTransaction(client, binding, batchId)
  const retained = await selectCommandBinding(client, binding, batchId, commandId)
  const original = retained[0]
  if (!original) {
    fail('media_command_binding_missing', 409)
  }
  const inputs = decodeMediaInputs(original.bytes, original.digest)
  const availableSubjects = new Set(
    [...capture.snapshot.parts, ...capture.snapshot.lots].map((subject) => subject.id),
  )
  if (inputs.batchId !== batchId || inputs.subjectIds.some((id) => !availableSubjects.has(id))) {
    fail('media_command_binding_corrupt', 409)
  }
  const retainedPins = await selectCommandPins(client, commandId)
  const actualPins = retainedPins.map((pin) => ({
    version_id: pin.versionId,
    blob_digest: pin.digest.toString('hex'),
    batch_id: pin.batchId,
  }))
  if (canonicalMedia(actualPins) !== canonicalMedia(mediaPinSet(inputs))) {
    fail('media_command_binding_corrupt', 409)
  }
  await verifyPinnedVersions(client, inputs)
  return inputs
}
