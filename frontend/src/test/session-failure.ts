import { validate, type SessionFailureSummaryDto } from '@invimport/contracts'

/** A retained failure's summary with no recorded cause, once the contract accepts it. */
export function retainedFailure(
  extra: Partial<SessionFailureSummaryDto> = {},
): SessionFailureSummaryDto {
  const failure: SessionFailureSummaryDto = {
    id: 'a0000000-0000-4000-8000-00000000000a',
    category: 'provider_network',
    summary: 'The provider could not be reached.',
    recovery: 'Start a fresh session.',
    details_available: true,
    failed_at: '2026-11-06T01:10:00.000Z',
    ...extra,
  }
  validate('SessionFailureSummary', failure)

  return failure
}
