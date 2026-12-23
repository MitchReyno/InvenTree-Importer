import type { ManualIssueDto } from '@invimport/contracts'

/** One reason a selection can't be reviewed or prepared; `message` holds at most 256 characters. */
export function issue(
  code: string,
  message: string,
  lotId: string | null = null,
  runId: string | null = null,
): ManualIssueDto {
  return { code, message, lot_id: lotId, run_id: runId }
}
