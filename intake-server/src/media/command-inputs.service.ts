import type { MediaInputs } from './inputs.service.ts'

/** A command's pins in the form and order they are stored and compared in. */
export function mediaPinSet(inputs: MediaInputs) {
  return inputs.versions
    .map((version) => ({
      version_id: version.versionId,
      blob_digest: version.digest,
      batch_id: inputs.batchId,
    }))
    .sort((left, right) => left.version_id.localeCompare(right.version_id))
}
