import type { SessionContinuationDto, SessionGroupLotDto } from '@invimport/contracts'

/**
 * A lot group's session from a lot's view when Match holds every lot: no lot's send reaches it,
 * so nothing a lot sends continues it until Match clears one (`throughPeer` in `continuation.ts`).
 */
export const ALL_HELD: SessionContinuationDto = {
  action: 'none',
  needs: [],
  lot: { standing: 'held', via: null },
  waits_for: ['match'],
}

type Continued = { continuation: SessionContinuationDto; lots?: SessionGroupLotDto[] }
type Undecided<T extends { continuation: SessionContinuationDto }> = Omit<T, 'continuation'> &
  Partial<Pick<T, 'continuation'>>

/** A session read as a test gives it, where its continuation and its lots' may be left out. */
export type Given<T extends Continued> = Omit<Undecided<T>, 'lots'> & {
  lots?: Undecided<SessionGroupLotDto>[]
}

/** Fills in what was left out: a lot continues as its session does, unless the test says otherwise. */
export function withContinuation<T extends Continued>(
  given: Given<T>,
  decide: () => SessionContinuationDto,
): T {
  const continuation = given.continuation ?? decide()
  return {
    ...given,
    continuation,
    ...(given.lots ? { lots: given.lots.map((lot) => ({ continuation, ...lot })) } : {}),
  } as unknown as T
}
