export interface LedgerEntry {
  level: number
  digest: string
}

/** Why the level and the ledger disagree with the document, and the state that mends it. */
export interface LedgerRepair {
  why: string
  level: number
  entries: LedgerEntry[]
}

export const LEDGER = 'contracts/tests/fixtures/client-write-levels.json'

/** The entries up to the first that doesn't follow the one before it by one level. */
function consecutiveEntries(entries: LedgerEntry[]): LedgerEntry[] {
  const gap = entries.findIndex(
    (entry, index) => index > 0 && entry.level !== entries[index - 1].level + 1,
  )
  return gap === -1 ? entries : entries.slice(0, gap)
}

/** What to set for this level and digest to agree with the ledger, or null when they do. */
export function ledgerRepair(
  entries: LedgerEntry[],
  level: number,
  digest: string,
): LedgerRepair | null {
  const kept = consecutiveEntries(entries)
  const last = kept.at(-1)
  if (!last) {
    return { why: `${LEDGER} is empty.`, level, entries: [{ level, digest }] }
  }
  const next = last.level + 1
  const raised = { level: next, entries: [...kept, { level: next, digest }] }
  if (kept.length < entries.length) {
    const why = `${LEDGER} has level ${entries[kept.length].level} after level ${last.level}, and levels rise by one.`
    return { why, ...raised }
  }
  // A level ahead is a bump someone meant, even where the document stays as it was.
  if (level > last.level) {
    return { why: `CLIENT_LEVEL is ${level}, which has no entry in ${LEDGER}.`, ...raised }
  }
  if (last.digest !== digest) {
    const why = `What a browser write accepts or answers changed since level ${last.level}, the last in ${LEDGER}.`
    return { why, ...raised }
  }
  return level === last.level
    ? null
    : {
        why: `CLIENT_LEVEL is ${level}, but ${LEDGER} ends at level ${last.level}.`,
        level: last.level,
        entries,
      }
}

/** The repair as steps for the contributor whose change made the test fail. */
export function repairSteps(repair: LedgerRepair, entries: LedgerEntry[]): string {
  const steps = [`Set CLIENT_LEVEL in contracts/src/client-level.ts to ${repair.level}.`]
  if (repair.entries !== entries) {
    const added = repair.entries.at(-1)!
    const entry = `{ "level": ${added.level}, "digest": "${added.digest}" }`
    const before = repair.entries.at(-2)
    steps.push(
      before && repair.entries.length <= entries.length
        ? `In ${LEDGER}, replace every entry after the first level ${before.level} with ${entry}.`
        : `In ${LEDGER}, append ${entry}.`,
      `Say in the comment on CLIENT_LEVEL what level ${added.level} sends or reads.`,
    )
    if (before) {
      steps.push(
        "Keep main's entries first and as they are: CI refuses an edit to one. Only if this branch " +
          `added the level ${before.level} entry and main has none, keep level ${before.level} instead ` +
          `and set that entry's digest to "${added.digest}".`,
      )
    }
  }
  return [
    repair.why,
    ...steps.map((step, index) => `${index + 1}. ${step}`),
    'To see what changed: git diff origin/main -- contracts/generated/openapi.json',
  ].join('\n')
}
