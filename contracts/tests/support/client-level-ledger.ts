export interface LedgerEntry {
  level: number
  digest: string
}

export const LEDGER = 'contracts/tests/fixtures/client-write-levels.json'

function isEntry(value: unknown): value is LedgerEntry {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const { level, digest, ...rest } = value as Partial<LedgerEntry>
  return (
    Number.isInteger(level) &&
    typeof digest === 'string' &&
    /^[0-9a-f]{64}$/.test(digest) &&
    Object.keys(rest).length === 0
  )
}

/** How the ledger, the level and the digest of the write contracts differ, or null when they agree. */
export function ledgerProblem(entries: LedgerEntry[], level: number, digest: string) {
  const bad = entries.findIndex(
    (entry, index) =>
      !isEntry(entry) || (index > 0 && entry.level !== entries[index - 1].level + 1),
  )
  if (bad !== -1) {
    const expected = bad === 0 ? 'a level' : `level ${entries[bad - 1].level + 1}`
    return `${LEDGER}, entry ${bad + 1}: expected ${expected} and a SHA-256 digest alone, actual ${JSON.stringify(entries[bad])}.`
  }
  const last = entries.at(-1)
  if (last?.level === level && last.digest === digest) {
    return null
  }
  return [
    `The last entry of ${LEDGER} differs from CLIENT_LEVEL and the write contracts.`,
    `  expected level ${last?.level}, digest ${last?.digest}`,
    `  actual   level ${level}, digest ${digest}`,
  ].join('\n')
}
