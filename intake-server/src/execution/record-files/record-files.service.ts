import type { Pool, PoolClient } from 'pg'
import { fileState, type FileState } from './file-state.ts'
import { selectRunFileAttempts, selectRunFiles } from './record-files.repository.ts'

type StoredFile = Awaited<ReturnType<typeof selectRunFiles>>[number]
export interface JournalledFile extends StoredFile {
  state: FileState
  /** The sequence of the last request made for it; null when there was none. */
  lastTried: bigint | null
}

/** A run's files in the order they were made, with what the journal says of each. */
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
    return { ...file, state: fileState(own, checks), lastTried: own.at(-1)?.sequence ?? null }
  })
}

/** What a file is of: an order has a provenance file and an archive, each with a latest one. */
export const fileKey = (file: Pick<StoredFile, 'purpose' | 'recordModel' | 'recordPk'>) =>
  `${file.purpose}:${file.recordModel}:${file.recordPk}`

/** The latest file of each record and purpose, which is the only one sent. */
export function latestFiles(files: readonly JournalledFile[]) {
  return [...new Map(files.map((file) => [fileKey(file), file])).values()]
}

/**
 * The order files are tried in: those never tried, then the one tried longest ago. A file that
 * always stops the rest is then behind them the next time.
 */
export function sendOrder(files: readonly JournalledFile[]) {
  const place = ({ lastTried }: JournalledFile) => lastTried ?? 0n

  return [...files].sort((left, right) => Number(place(left) - place(right)))
}
