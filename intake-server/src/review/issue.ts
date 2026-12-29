import type { ManualIssueDto } from '@invimport/contracts'

/** Characters of a file's label an issue quotes, within the message's 256. */
const QUOTED_LABEL_CHARACTERS = 80

/** A file's label as an issue quotes it: a long one is cut short. */
export function quotedLabel(label: string) {
  const characters = [...label]
  return characters.length > QUOTED_LABEL_CHARACTERS
    ? `${characters.slice(0, QUOTED_LABEL_CHARACTERS - 1).join('')}…`
    : label
}

/** How to change text InvenTree would refuse as HTML (`readsAsHtml`). */
export const HTML_TEXT_ADVICE =
  'Put a space after each “<” and “&”, and write a character like “°” instead of its code. In a link, remove the part with the “&”.'

/** One reason a selection can't be reviewed or prepared; `message` holds at most 256 characters. */
export function issue(
  code: string,
  message: string,
  lotId: string | null = null,
  runId: string | null = null,
): ManualIssueDto {
  return { code, message, lot_id: lotId, run_id: runId }
}
