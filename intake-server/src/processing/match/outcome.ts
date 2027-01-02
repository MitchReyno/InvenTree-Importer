import { canonicalRecord, strictJson } from '@invimport/contracts/json'
import type {
  DecidedTarget,
  MatchCandidateDto,
  MatchContributionHitDto,
  MatchDecisionDto,
  MatchIdentityDto,
  MatchKeyDto,
  MatchOutcomeDto,
  MatchPartCandidateDto,
  MatchQuestionKindDto,
  MatchQuestionNoteDto,
} from '@invimport/contracts'
import { RESEARCH_GAP_FIELDS, validate } from '@invimport/contracts'
import { searchable } from './keys.ts'

/** One manufacturer Part an existing Part lists; a blank MPN is left out. */
export interface ListedMaker {
  mpn?: string
  manufacturer: { pk: string; name: string }
}

/** Every manufacturer Part an existing Part lists, as InvenTree gave them. */
export interface PartIdentity {
  part_pk: string
  makers: ListedMaker[]
  /** Whether `makers` is all of them: with any missing, the Part gives a lot no value. */
  complete: boolean
}

/** The InvenTree Part the lot is on in Capture, as Match last read it. */
export interface CapturePart {
  pk: string
  name: string
  ipn?: string
  has_image: boolean
  /** One that is `gone` is no longer in InvenTree, so it isn't offered. */
  state: 'active' | 'inactive' | 'gone'
}

/** What one settled search found, retained with its request. */
export interface MatchResult {
  schema_version: 'bench-intake-match-result/1'
  lot_id: string
  generation: string
  /** The target context the reads were made in; a decision checks it is still current. */
  target_context_id: string
  /**
   * `remote` searched InvenTree and other batches; `local_only` had no strong key, so only the
   * import reference was looked up; `unavailable` couldn't read InvenTree.
   */
  searched: 'remote' | 'local_only' | 'unavailable'
  keys: MatchKeyDto[]
  candidates: MatchCandidateDto[]
  /** The Parts among them that InvenTree marks as inactive, when there are any. */
  inactive?: string[]
  /** The Part the lot was on in Capture when it was searched, whether the search found it or not. */
  capture_part?: CapturePart
  /** What each Part found or chosen lists, which a decision for that Part gives the lot. */
  part_identities?: PartIdentity[]
  contribution?: MatchContributionHitDto
  verdict: 'none' | 'exact' | 'possible' | 'duplicate'
  notes: MatchQuestionNoteDto[]
}

/** The verdict of what was found: a duplicate first, then an exact candidate, then any. */
export function verdictOf(
  candidates: readonly MatchCandidateDto[],
  contribution: MatchContributionHitDto | undefined,
): MatchResult['verdict'] {
  if (
    contribution ||
    candidates.some((candidate) => candidate.kind === 'part' && candidate.verdict === 'duplicate')
  ) {
    return 'duplicate'
  }
  if (candidates.some((candidate) => candidate.kind === 'part' && candidate.verdict === 'exact')) {
    return 'exact'
  }
  return candidates.length ? 'possible' : 'none'
}

/**
 * A Part as a decision covers it: its stock with the lot's batch code, whether it has an image and
 * which fillable fields it lacks, since those set the options offered and the modes they set.
 */
function partCovered(candidate: MatchPartCandidateDto) {
  const stock = candidate.stock.map((item) => item.pk).sort()
  const gaps = candidate.missing
    .flatMap((missing) => {
      if (missing.kind === 'parameter') {
        return [`parameter:${missing.template}`]
      }
      return missing.kind === 'datasheet' || missing.kind === 'part_image' ? [missing.kind] : []
    })
    .sort()
  return `part:${candidate.part.pk}:${stock.join(',')}:${candidate.part.has_image}:${gaps.join(',')}`
}

/**
 * The candidates a decision covers, as canonical text: each Part with the stock it showed, each
 * competing lot and any contribution hit, with what each Part lacks. Two results that cover the same are equivalent, so a
 * repeat search keeps the decision and the proposals pinned to it.
 */
export function coveredOf(result: Pick<MatchResult, 'candidates' | 'contribution'>) {
  const items = result.candidates.map((candidate) =>
    candidate.kind === 'part' ? partCovered(candidate) : `lot:${candidate.lot_id}`,
  )
  if (result.contribution) {
    // The stock status is part of what the question says, when the operator may see it.
    items.push(
      result.contribution.readable ? `contribution:${result.contribution.stock}` : 'contribution',
    )
  }
  return canonicalRecord(items.sort())
}

/** A choice step offers at most six options, so at most two Part candidates get their own. */
export const OPTION_PARTS = 2

/** The Part candidates a question has options for. */
export function offeredParts(candidates: readonly MatchCandidateDto[]) {
  return candidates
    .filter((candidate): candidate is MatchPartCandidateDto => candidate.kind === 'part')
    .slice(0, OPTION_PARTS)
}

/** What a question says of the lot's Part in Capture, unless its candidates' options offer it. */
export function partInCapture({
  candidates,
  capture_part: part,
}: Pick<MatchResult, 'candidates' | 'capture_part'>) {
  return offeredParts(candidates).some((offered) => offered.part.pk === part?.pk) ? undefined : part
}

/** Whether InvenTree marked this Part as inactive when the search or question was made. */
export function partInactive(
  { inactive, capture_part: own }: Pick<MatchResult, 'inactive' | 'capture_part'>,
  partPk: string | null,
) {
  return (
    partPk !== null &&
    (inactive?.includes(partPk) === true || (own?.pk === partPk && own.state === 'inactive'))
  )
}

/**
 * Whether the operator took the outcome's Part as inactive: the question they answered said so, or
 * none was asked, as when they choose the Part in Capture, where any Part that can be read will do.
 */
export function acceptedInactive(
  question: Pick<MatchResult, 'inactive' | 'capture_part'> | undefined,
  partPk: string | null,
) {
  return !question || partInactive(question, partPk)
}

/** A search's findings for the Part the lot is on in Capture now, which may have changed since. */
export function foundFor(result: MatchResult, partPk: string | undefined): MatchResult {
  const { capture_part: part, ...found } = result
  return part && part.pk === partPk ? result : found
}

/**
 * Whether a decision adds stock to a Part no search had found: the operator's own choice. Its Part
 * isn't among those the decision covers.
 */
export function operatorsChoice({
  covered,
  targetPartPk,
}: {
  covered: string
  targetPartPk: string | null
}) {
  const items = strictJson(covered) as string[]
  return targetPartPk !== null && !items.some((item) => item.startsWith(`part:${targetPartPk}:`))
}

/** Whether the operator left the lot out because an import round had claimed it. */
export function restsOnClaim({ outcome, covered }: { outcome: MatchOutcomeDto; covered: string }) {
  const items = strictJson(covered) as string[]
  return leavesOut(outcome) && items.some((item) => item.split(':')[0] === 'contribution')
}

function leavesOut({ basis }: MatchOutcomeDto) {
  return basis.kind === 'decision' && basis.decision === 'already_imported'
}

/**
 * What an open question shows, as canonical text: what a decision covers, and each candidate's
 * verdict, matched keys, gaps and stock quantities, so a repeat search that changes any of them
 * asks afresh rather than leaving a question answerable for figures it no longer shows.
 */
export function questionCoveredOf(
  result: Pick<MatchResult, 'candidates' | 'contribution' | 'capture_part' | 'inactive'>,
) {
  // Each candidate as the question quotes it: its verdict, what matched and every gap.
  const quoted = result.candidates.map((candidate) =>
    canonicalRecord(
      candidate.kind === 'part'
        ? {
            pk: candidate.part.pk,
            verdict: candidate.verdict,
            matched_by: candidate.matched_by,
            missing: candidate.missing,
            parameters_known: candidate.parameters_known,
            ...(candidate.company_parts_apply === false ? { company_parts_apply: false } : {}),
            ...(result.inactive?.includes(candidate.part.pk) ? { inactive: true } : {}),
            stock: candidate.stock.map((item) => `${item.pk}:${item.quantity}`).sort(),
          }
        : { lot_id: candidate.lot_id, matched_by: candidate.matched_by },
    ),
  )
  // One the options offer already is named only when it is inactive.
  const { capture_part: part } = result
  const own = part?.state === 'inactive' ? part : partInCapture(result)
  return canonicalRecord([coveredOf(result), ...quoted.sort(), ...(own ? [{ ...own }] : [])])
}

/** The modes identifying a lot sets: Research identifies it, and Images waits for Match. */
export const IDENTIFY_MODES: Pick<MatchOutcomeDto, 'research' | 'images'> = {
  research: { stage: 'research', mode: 'identify' },
  images: { stage: 'images', mode: 'waiting' },
}

/** The stage modes a decision sets, given the Part it targets. */
export function decisionModes(
  decision: MatchDecisionDto,
  candidate: Pick<MatchPartCandidateDto, 'part' | 'missing'> | undefined,
): Pick<MatchOutcomeDto, 'research' | 'images'> {
  if (decision === 'already_imported') {
    return {
      research: { stage: 'research', mode: 'skipped' },
      images: { stage: 'images', mode: 'skipped' },
    }
  }
  if (decision === 'new_part' || !candidate) {
    return {
      research: { stage: 'research', mode: 'full' },
      images: { stage: 'images', mode: 'full' },
    }
  }
  const images = {
    stage: 'images' as const,
    mode: 'stock' as const,
    part_image: !candidate.part.has_image,
  }
  if (decision === 'add_stock') {
    return { research: { stage: 'research', mode: 'skipped' }, images }
  }
  // Fill what's missing researches only the datasheet and key parameters InvenTree lacks; the
  // Part image is Images'.
  const fields = RESEARCH_GAP_FIELDS.filter((field) =>
    candidate.missing.some((missing) =>
      field === 'datasheet' ? missing.kind === 'datasheet' : missing.kind === 'parameter',
    ),
  )
  return {
    research: fields.length
      ? { stage: 'research', mode: 'gaps', fields: [...fields] }
      : { stage: 'research', mode: 'skipped' },
    images,
  }
}

/**
 * An outcome record, checked against the contract: identifying pairs only with Research
 * identifying and Images waiting, a clear verdict or decision with the other modes.
 */
export function outcomeRecord(
  lotId: string,
  revision: bigint,
  basis: MatchOutcomeDto['basis'],
  modes: Pick<MatchOutcomeDto, 'research' | 'images'>,
): MatchOutcomeDto {
  const outcome: unknown = {
    schema_version: 'bench-intake-match-outcome/1',
    lot_id: lotId,
    revision: revision.toString(),
    basis,
    ...modes,
  }
  validate('MatchOutcome', outcome)
  return outcome as MatchOutcomeDto
}

/** What the lot had when its search settled. */
export interface MatchStanding {
  /**
   * The outcome in force for the lot's current identity and key set; none while a question is
   * open, after one was left held, or when the outcome was decided for another identity.
   */
  outcome?: {
    outcome: MatchOutcomeDto
    covered: string
    targetPartPk: string | null
    /** The operator's own choice of an existing Part, which no search had found (`operatorsChoice`). */
    chosen?: boolean
    /** Whether they took its Part as inactive (`acceptedInactive`). */
    inactiveAccepted?: boolean
  }
  /**
   * The latest outcome recorded, in force or not: a question opened after an add stock decision
   * leaves that decision here, so a later clear search still can't drop its target.
   */
  recorded?: {
    outcome: MatchOutcomeDto
    covered: string
    chosen?: boolean
    /** Whose identity it was decided for; omitted when its search isn't known. */
    decidedFor?: MatchIdentityDto['kind'] | undefined
    /** Whether it was decided for the lot's current identity revision and key set. */
    pinned?: boolean
  }
  /** Whether the operator added the lot and it has no photos, under the binding Match searched. */
  withoutPhotos?: boolean
  /** The open question, with what it shows (`questionCoveredOf`) and the identity it asked of. */
  openQuestion?: {
    kind: MatchQuestionKindDto
    covered: string
    identity?: MatchIdentityDto
    /**
     * Set when an unresolved or replacing amendment opened it with no search: whether that
     * amendment still holds.
     */
    amendment?: 'current' | 'stale'
    /** Whether the search settling was for the Capture binding the question was asked under. */
    bindingHeld?: boolean
    /** Whether it was asked for the lot's current identity revision and key set. */
    pinned?: boolean
  }
  identity: MatchIdentityDto
  /**
   * The InvenTree Part the lot is bound to in Capture now, or null for a draft or none; omitted
   * when not known. A binding the outcome didn't set means the operator changed the target.
   */
  captureTarget?: string | null
}

/**
 * Whether the lot's Capture binding must agree with the outcome: a decision binds it (to a Part,
 * or to a draft for a new one) and a clear search leaves it on a draft; a lot left out doesn't.
 */
export function checksTarget(outcome: MatchOutcomeDto) {
  return !leavesOut(outcome)
}

/** The InvenTree Part an outcome binds the lot to: add stock and fill what's missing name one. */
export function outcomeTarget(
  outcome: { outcome: MatchOutcomeDto; targetPartPk: string | null } | undefined,
) {
  const basis = outcome?.outcome.basis
  const existing =
    basis?.kind === 'decision' && (basis.decision === 'add_stock' || basis.decision === 'fill_gaps')
  return existing ? outcome!.targetPartPk : null
}

/** What the outcome decided for the lot's target, as `targetAgrees` compares it. */
export function decidedTarget(
  outcome: { outcome: MatchOutcomeDto; targetPartPk: string | null },
  /** The Parts the outcome covered. */
  covered: Iterable<string>,
): DecidedTarget {
  const target = outcomeTarget(outcome)
  if (target !== null) {
    return { kind: 'existing', pk: target }
  }
  const basis = outcome.outcome.basis
  return basis.kind === 'decision' && basis.decision === 'new_part'
    ? { kind: 'new_part', declined: [...covered] }
    : { kind: 'clear' }
}

/** What has changed since the operator left a lot out, which Match then asks about again. */
export type LeftOutChange =
  'round_over' | 'photos_left' | 'identity_changed' | 'found_changed' | 'reopened'

/** What settling a search does to the lot. */
export type MatchStep =
  | { kind: 'unavailable' }
  | { kind: 'keep' }
  | { kind: 'keep_question' }
  | { kind: 'question'; questionKind: MatchQuestionKindDto; leftOut?: LeftOutChange }
  | { kind: 'clear' }
  /** Nothing to search with yet: Research identifies the lot first, and Images waits. */
  | { kind: 'identify' }

/**
 * Whether the lot's outcome sends stock to an existing Part Match decided on. The operator's own
 * choice in Capture isn't asked about once Capture no longer selects it: that was their change.
 */
function targetsExistingPart(standing: MatchStanding) {
  const latest = standing.outcome ?? standing.recorded
  const basis = latest?.outcome.basis
  return (
    basis?.kind === 'decision' &&
    (basis.decision === 'add_stock' || basis.decision === 'fill_gaps') &&
    latest?.chosen !== true
  )
}

/** Whether the operator's choice of an existing Part is in force and still Capture's. */
function choiceStands(standing: MatchStanding) {
  return (
    standing.outcome?.chosen === true &&
    standing.captureTarget !== undefined &&
    standing.captureTarget === outcomeTarget(standing.outcome)
  )
}

/**
 * Whether the Part the outcome adds stock to has become inactive since the operator took it. One
 * they chose themselves may also be gone; a gone Part that Match found is no longer a candidate.
 */
function targetChanged(result: MatchResult, standing: MatchStanding) {
  const gone = choiceStands(standing) && result.capture_part?.state === 'gone'
  return (
    gone ||
    (standing.outcome?.inactiveAccepted === false &&
      partInactive(result, outcomeTarget(standing.outcome)))
  )
}

/**
 * How a kept choice's Images works once its Part's detail was read: on its stock alone, or on the
 * Part's picture too when it has none. Undefined when nothing changes.
 */
export function chosenImages(
  { outcome: kept }: MatchStanding,
  { capture_part: part }: Pick<MatchResult, 'capture_part'>,
): MatchOutcomeDto['images'] | undefined {
  if (!kept?.chosen || !part || part.pk !== kept.targetPartPk || part.state === 'gone') {
    return undefined
  }
  const { images } = kept.outcome
  return images.mode === 'stock' && images.part_image !== part.has_image
    ? undefined
    : { stage: 'images', mode: 'stock', part_image: !part.has_image }
}

/**
 * Why a lot the operator last left out is asked about again, once no round claims it; undefined
 * while that answer holds, or when it wasn't their last. They are always asked, so work never
 * starts on a lot they left out.
 */
function leftOutChange(
  { recorded, outcome, withoutPhotos }: MatchStanding,
  result: MatchResult,
): LeftOutChange | undefined {
  if (!recorded || !leavesOut(recorded.outcome)) {
    return undefined
  }
  if (restsOnClaim(recorded)) {
    return 'round_over'
  }
  // With no identifiers, Examine's identity and the operator's say the same, so it is still pinned.
  if (withoutPhotos && recorded.decidedFor === 'examine') {
    return 'photos_left'
  }
  if (recorded.pinned === false) {
    return 'identity_changed'
  }
  if (result.candidates.length && recorded.covered !== coveredOf(result)) {
    return 'found_changed'
  }
  return outcome ? undefined : 'reopened'
}

/**
 * The rule a settled search follows. A hit on the lot's own approved contribution or a candidate
 * asks the operator, unless the decision or the open question already covers exactly the same;
 * no candidates is a clear verdict, unless it would drop an existing-Part target, or the
 * operator's own identity had nothing to search with.
 */
export function nextStep(result: MatchResult, standing: MatchStanding): MatchStep {
  if (result.searched === 'unavailable') {
    return { kind: 'unavailable' }
  }
  const covered = coveredOf(result)

  const shown = questionCoveredOf(result)

  const asking = (questionKind: MatchQuestionKindDto): MatchStep => {
    // Kept only for the identity, key set and Capture binding it was asked for, as an answer is
    // taken only for those; under others it is asked anew. One whose amendment went stale takes
    // no answer and would be searched for ever.
    if (
      standing.openQuestion?.amendment !== 'stale' &&
      standing.openQuestion?.kind === questionKind &&
      standing.openQuestion.covered === shown &&
      standing.openQuestion.pinned !== false &&
      standing.openQuestion.bindingHeld !== false
    ) {
      return { kind: 'keep_question' }
    }
    return { kind: 'question', questionKind }
  }

  // An amendment's question (replacing or unresolved) stands until it is answered, while the
  // identity it asked about is still the lot's: a new identity from Examine or the operator is
  // searched afresh.
  if (
    standing.openQuestion?.amendment === 'current' &&
    standing.openQuestion.bindingHeld !== false &&
    standing.openQuestion.pinned !== false &&
    canonicalRecord(standing.openQuestion.identity ?? null) === canonicalRecord(standing.identity)
  ) {
    return { kind: 'keep_question' }
  }
  if (result.contribution) {
    // What became of its stock since doesn't change the answer.
    if (standing.outcome && restsOnClaim(standing.outcome)) {
      return { kind: 'keep' }
    }
    return asking('contribution')
  }
  const leftOut = leftOutChange(standing, result)
  if (leftOut) {
    const unfound = result.capture_part ? 'target_lost' : 'unresolved'
    const step = asking(result.candidates.length ? 'candidates' : unfound)
    return step.kind === 'question' ? { ...step, leftOut } : step
  }
  // Capture binds the lot to another Part than its outcome did, or to an existing Part with none
  // decided yet: it is decided afresh rather than researched as found.
  if (
    standing.captureTarget !== undefined &&
    standing.captureTarget !== outcomeTarget(standing.outcome) &&
    (!standing.outcome || checksTarget(standing.outcome.outcome))
  ) {
    return asking(result.candidates.length ? 'candidates' : 'target_lost')
  }
  if (targetChanged(result, standing)) {
    return asking(result.candidates.length ? 'candidates' : 'target_lost')
  }
  if (result.candidates.length) {
    if (
      standing.outcome?.outcome.basis.kind === 'decision' &&
      standing.outcome.covered === covered
    ) {
      return { kind: 'keep' }
    }
    return asking('candidates')
  }
  // Nothing found besides the Part the operator chose for their lot: their decision stands.
  if (choiceStands(standing)) {
    return { kind: 'keep' }
  }
  if (targetsExistingPart(standing)) {
    return asking('target_lost')
  }
  const identifying = standing.outcome?.outcome.basis.kind === 'identify'
  // Examine's identity had nothing to search with: Research identifies the lot first, unless an
  // amendment already tried and still left nothing to search with, which the operator decides.
  // An outcome decided for another identity isn't in `standing.outcome`, so none carries over.
  if (
    standing.identity.kind === 'examine' &&
    result.searched === 'local_only' &&
    (!standing.outcome || identifying)
  ) {
    if (standing.identity.amendments?.length) {
      return asking('unresolved')
    }
    return identifying ? { kind: 'keep' } : { kind: 'identify' }
  }
  // Identification gave Match keys that found nothing: a clear verdict, run in full.
  if (identifying) {
    return { kind: 'clear' }
  }
  const decided = standing.outcome?.outcome.basis.kind === 'decision'
  // An operator's lot with no strong key is asked about rather than identified by Research,
  // even after an earlier clear search on keys since removed.
  if (standing.identity.kind === 'operator' && !searchable(result.keys) && !decided) {
    return asking('unresolved')
  }
  if (!standing.outcome) {
    return { kind: 'clear' }
  }
  return { kind: 'keep' }
}
