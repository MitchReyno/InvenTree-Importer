export interface LedgerEntry {
  level: number
  digest: string
}

interface LedgerState {
  level: number
  entries: LedgerEntry[]
}

/** Why the level and the ledger disagree with the document, and the state that mends it. */
export interface LedgerRepair extends LedgerState {
  why: string
  /** The state to reach instead when this branch, not main, added the last good entry. */
  unmerged: LedgerState | null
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

/** The entries up to the first that is malformed or doesn't follow the one before it by one level. */
function goodEntries(entries: LedgerEntry[]): LedgerEntry[] {
  const bad = entries.findIndex(
    (entry, index) =>
      !isEntry(entry) || (index > 0 && entry.level !== entries[index - 1].level + 1),
  )
  return bad === -1 ? entries : entries.slice(0, bad)
}

/** What to set for this level and digest to agree with the ledger, or null when they do. */
export function ledgerRepair(
  entries: LedgerEntry[],
  level: number,
  digest: string,
): LedgerRepair | null {
  const kept = goodEntries(entries)
  const last = kept.at(-1)
  if (!last) {
    const why = `${LEDGER} has no valid first entry.`
    return { why, level, entries: [{ level, digest }], unmerged: null }
  }
  const next = last.level + 1
  const raised = {
    level: next,
    entries: [...kept, { level: next, digest }],
    unmerged:
      last.digest === digest
        ? null
        : { level: last.level, entries: [...kept.slice(0, -1), { level: last.level, digest }] },
  }
  if (kept.length < entries.length) {
    const found = JSON.stringify(entries[kept.length])
    const why = `${LEDGER} has ${found} after level ${last.level}. Each entry is a level one above the last and a digest.`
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
  if (level === last.level) {
    return null
  }
  const why = `CLIENT_LEVEL is ${level}, but ${LEDGER} ends at level ${last.level}.`
  return { why, level: last.level, entries, unmerged: null }
}

function entryText({ level, digest }: LedgerEntry): string {
  return `{ "level": ${level}, "digest": "${digest}" }`
}

/** The repair as steps for the contributor whose change made the test fail. */
export function repairSteps(repair: LedgerRepair, entries: LedgerEntry[]): string {
  // The test sees neither main's ledger nor its schemas, and the steps after the first need both.
  const steps = [
    "Bring this branch up to date with main. Keep main's entries first and unchanged in " +
      `${LEDGER} and run pnpm contracts:generate. If that changed anything, run this test again ` +
      'and follow its new steps instead.',
  ]
  if (repair.unmerged) {
    const { level, entries: own } = repair.unmerged
    steps.push(
      `Only if main has no level ${level} entry, because this branch added it: set CLIENT_LEVEL to ${level}, ` +
        `replace that entry and any after it with ${entryText(own.at(-1)!)}, and stop here.`,
    )
  }
  steps.push(`Set CLIENT_LEVEL in contracts/src/client-level.ts to ${repair.level}.`)
  if (repair.entries !== entries) {
    const added = repair.entries.at(-1)!
    const before = repair.entries.at(-2)
    const replaced = before ? `every entry after the first level ${before.level}` : 'every entry'
    steps.push(
      repair.entries.length <= entries.length
        ? `In ${LEDGER}, replace ${replaced} with ${entryText(added)}.`
        : `In ${LEDGER}, append ${entryText(added)}.`,
      `Say in the comment on CLIENT_LEVEL what level ${added.level} sends or reads.`,
    )
  }
  return [
    repair.why,
    ...steps.map((step, index) => `${index + 1}. ${step}`),
    'To see what changed: git diff origin/main -- contracts/generated/openapi.json',
  ].join('\n')
}
