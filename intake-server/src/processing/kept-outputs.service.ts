import type { PoolClient } from 'pg'
import type { OutputPatchDto, ProcessingJobDto } from '@invimport/contracts'
import { sealed } from './model.ts'
import { notCurrent } from './identity-basis.service.ts'
import { insertKeptOutput, selectHeldCopy } from './kept-outputs.repository.ts'

/** The earlier output a new one is kept from, and what changed in it. */
export interface KeptFrom {
  proposalId: string
  patch: ReturnType<typeof sealed>
}

export function keptFrom(proposalId: string, patch: OutputPatchDto = []): KeptFrom {
  return { proposalId, patch: sealed(patch) }
}

export function recordKeptOutput(client: PoolClient, id: string, lotId: string, kept: KeptFrom) {
  return insertKeptOutput(client, {
    proposalId: id,
    keptFrom: kept.proposalId,
    lotId,
    patchBytes: kept.patch.bytes,
    patchDigest: kept.patch.digest,
  })
}

/** The output, or its copy kept whole, when it is the lot's newest: keeping it again adds nothing. */
export async function currentCopy(
  client: PoolClient,
  output: { proposalId: string; jobId: string; lotId: string },
) {
  const held = (await selectHeldCopy(client, output)).rows[0]
  return held && !(await notCurrent(client, [held.id])).size ? held : undefined
}

/** The kept output's columns, as the proposal reads join them; all null for any other output. */
export interface KeptColumns {
  kept_from: string | null
  kept_under: string | null
  patch_bytes: Buffer | null
}

type KeptFields = Pick<
  ProcessingJobDto['proposals'][number],
  'kept_from' | 'kept_under' | 'patched_fields'
>

/** What a retained output says about being kept: the output it came from and what was changed. */
export function keptFields({ kept_from, kept_under, patch_bytes }: KeptColumns): KeptFields {
  if (!kept_from || !patch_bytes) {
    return {}
  }
  const patch = JSON.parse(patch_bytes.toString('utf8')) as OutputPatchDto
  // A path starts at one of the output's own members.
  const fields = [...new Set(patch.map(({ path }) => String(path[0])))].sort()
  return {
    kept_from,
    ...(kept_under ? { kept_under } : {}),
    ...(fields.length ? { patched_fields: fields } : {}),
  }
}
