/** The comment a Part's datasheet attachment carries, as the importer and the executor write it. */
export const DATASHEET_COMMENT = 'Datasheet'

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
