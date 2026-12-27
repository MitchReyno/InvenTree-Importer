/**
 * The Part a lot's stock will actually go to: an existing Part Capture chose, the Part an earlier
 * run of this intake created for the lot's draft, or a Part this run creates.
 */
export type ResolvedTarget =
  { kind: 'existing'; pk: string } | { kind: 'prior'; pk: string } | { kind: 'new' }

/**
 * What a lot's Match outcome decided for its target: an existing Part to add stock to or fill, an
 * explicit New Part, with the Parts its question showed, or a clear verdict (no candidate, so a
 * Part of the lot's own).
 */
export type DecidedTarget =
  | { kind: 'existing'; pk: string }
  | { kind: 'new_part'; declined: readonly string[] }
  | { kind: 'clear' }

/**
 * Whether a lot's resolved target agrees with its Match outcome, the one rule preparation,
 * approval and Records apply. A decided existing Part must be the Part the stock goes to. An
 * explicit New Part and a clear verdict take a new Part, or the Part an earlier run created for the
 * same draft (a later round of that intake). A New Part whose question showed that Part declined
 * it, so the lot needs a draft of its own.
 */
export function targetAgrees(decided: DecidedTarget, resolved: ResolvedTarget) {
  switch (decided.kind) {
    case 'existing':
      return resolved.kind !== 'new' && resolved.pk === decided.pk
    case 'new_part':
      return (
        resolved.kind === 'new' ||
        (resolved.kind === 'prior' && !decided.declined.includes(resolved.pk))
      )
    case 'clear':
      return resolved.kind === 'new' || resolved.kind === 'prior'
  }
}
