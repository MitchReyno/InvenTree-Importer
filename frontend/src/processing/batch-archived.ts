type Read = { revision: string; archived: boolean }

/**
 * Whether the batch is archived, by the newest read known. Archiving and resuming each move the
 * batch's revision on, and any of the reads can be first to see it.
 */
export function batchArchived(shown: Read, ...others: (Read | undefined)[]) {
  return others.reduce<Read>(
    (newest, read) => (read && BigInt(read.revision) > BigInt(newest.revision) ? read : newest),
    shown,
  ).archived
}
