import { transaction } from '#/db/database.ts'
import type { EffectsPlan } from '#/execution/effects/effects-plan.ts'
import type { StageEffectsPlanInput } from '#/execution/effects/stage-effects-plan.ts'
import { encodeRecordBasis, type RecordBasis } from '#/execution/record-files/basis.ts'
import type { EncodedEvidenceArchive } from '#/execution/record-files/evidence-archive.ts'
import {
  endRequest,
  requestFiles,
  takeUpRequest,
} from '#/execution/record-files/record-file-requests.service.ts'
import { latestFiles, runFiles } from '#/execution/record-files/record-files.service.ts'
import type { Effects } from './effects-fixture.ts'
import { sendFilesInProcess } from './in-process-apply.ts'
import { recordBasis } from './record-files.ts'

/** Reserves a round that names its basis, and sends its files as the runner has them sent. */
export async function reserveWithFiles(
  f: Effects,
  fields: Partial<StageEffectsPlanInput> = {},
  known: Partial<RecordBasis> = {},
  archive?: EncodedEvidenceArchive,
) {
  const operations = fields.operations ?? [f.stock('a')]
  const basis = encodeRecordBasis(recordBasis({ operations } as EffectsPlan, known))
  const recordFiles = {
    basisDigest: basis.digest.toString('hex'),
    ...(archive ? { archiveDigest: archive.digest.toString('hex') } : {}),
  }
  const { runId, plan } = await f.reserve({ ...fields, operations, recordFiles })
  const { pool } = f.fixture.db

  return {
    runId,
    plan,
    /** One request, ended as the runner ends one, however its sending ends. */
    async send(options: Parameters<typeof sendFilesInProcess>[3] = {}) {
      const requestId = await transaction(pool, async (client) => {
        const id = await requestFiles(client, runId, null, 1n)
        await takeUpRequest(client, id, 1n)
        return id
      })
      try {
        const input = {
          requestId,
          round: '1',
          approvedAt: '2026-12-02T00:00:00.000Z',
          basis: basis.bytes.toString('utf8'),
          archive: archive?.bytes.toString('utf8') ?? null,
        }
        return await sendFilesInProcess(f.fixture, runId, input, options)
      } finally {
        await transaction(pool, (client) => endRequest(client, requestId, 'done'))
      }
    },
    files: () => runFiles(pool, runId),
    /** Each record's latest file by its model, and why it isn't attached. */
    reasons: async () =>
      latestFiles(await runFiles(pool, runId)).map(({ recordModel, state }) => [
        recordModel,
        state.reason,
      ]),
  }
}
