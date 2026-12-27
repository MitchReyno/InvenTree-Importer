import type { Pool, PoolClient } from 'pg'
import { fileState, type FileState } from './file-state.ts'
import { selectRunFileAttempts, selectRunFiles } from './record-files.repository.ts'

type StoredFile = Awaited<ReturnType<typeof selectRunFiles>>[number]
export interface JournalledFile extends StoredFile {
  state: FileState
}

/** A run's provenance files in the order they were made, with what the journal says of each. */
export async function runFiles(
  client: Pool | PoolClient,
  runId: string,
): Promise<JournalledFile[]> {
  const files = await selectRunFiles(client, runId)
  if (!files.length) {
    return []
  }
  const attempts = await selectRunFileAttempts(client, runId)
  return files.map((file) => {
    const own = attempts.filter((attempt) => attempt.fileId === file.id)
    const checks = own.flatMap(({ sequence, checked }) =>
      checked ? [{ sequence, outcome: checked }] : [],
    )
    return { ...file, state: fileState(own, checks) }
  })
}

export const fileRecord = (file: Pick<StoredFile, 'recordModel' | 'recordPk'>) =>
  `${file.recordModel}:${file.recordPk}`

/** The latest file of each record, which is the only one sent. */
export function latestFiles(files: readonly JournalledFile[]) {
  return [...new Map(files.map((file) => [fileRecord(file), file])).values()]
}
