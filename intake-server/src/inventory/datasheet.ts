import { proveCompleteList, type ListPage, type ListScope } from './complete-list.ts'
import type { MatchAttachment } from './match-reads.ts'

/** The comment a Part's datasheet attachment carries, as the importer and the executor write it. */
export const DATASHEET_COMMENT = 'Datasheet'
/** The comment of the whole document beside a datasheet cut from it, as the importer writes it. */
export const FULL_DATASHEET_COMMENT = 'Datasheet (full document)'

/**
 * Whether a Part attachment is its datasheet: its comment starts "Datasheet", ignoring case and
 * leading space, as the importer's own check does. A file name or link that mentions a datasheet
 * doesn't count. Match's gap check, so preparation, and the executor's re-read all use this.
 */
export function isDatasheetAttachment(attachment: { comment: string | null }) {
  return (
    attachment.comment !== null &&
    attachment.comment.trim().toLowerCase().startsWith(DATASHEET_COMMENT.toLowerCase())
  )
}

/**
 * What one list of a record's attachments shows of its datasheet, apart from those this run made.
 * Any page can show one is there, but only a list proved complete shows none is.
 */
export function datasheetFinding(
  page: ListPage<MatchAttachment>,
  scope: ListScope,
  own: readonly string[] = [],
): 'present' | 'absent' | 'unknown' {
  if (page.rows.some((row) => isDatasheetAttachment(row) && !own.includes(row.pk))) {
    return 'present'
  }
  return proveCompleteList([page], scope).kind === 'complete' ? 'absent' : 'unknown'
}
