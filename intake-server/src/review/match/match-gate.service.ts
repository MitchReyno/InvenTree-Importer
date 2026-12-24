import { clock } from '#/time/clock.ts'
import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import type { ManualIssueDto } from '@invimport/contracts'
import { canonicalRecord, strictJson } from '@invimport/contracts/json'
import { transaction } from '#/db/database.ts'
import { sha256, verifyBytes } from '#/db/authority.ts'
import { fail } from '#/capture/model.ts'
import type {
  MatchListResult,
  MatchReader,
  MatchRecordResult,
  MatchRowsByKind,
} from '#/inventory/match-reads.ts'
import {
  LIST_MAX_TIMEOUT_MS,
  type MatchListKind,
  type MatchListOperation,
  type ReadOperation,
} from '#/inventory/transport.ts'
import { proveCompleteList } from '#/inventory/complete-list.ts'
import { PART_PARAMETER_MODEL } from '#/inventory/match-reads.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import { batchInputVersion } from '#/processing/stage-policy.service.ts'
import {
  pinnedValidationRefusal,
  validationFindings,
  validationSearch,
  validationStanding,
  type ValidationFinding,
  type ValidationSearch,
  type ValidationStanding,
} from '#/processing/match/validation.service.ts'
import { issue, type ManualMaterial } from '#/review/model.ts'
import { resolvedTarget } from '#/review/resolved-target.ts'
import type { PartBinding } from '#/execution/effects/effects-plan.ts'
import { decidedTarget } from '#/processing/match/outcome.ts'
import { targetAgrees } from '@invimport/contracts'
import { redactRuns } from '#/review/run-access.service.ts'
import type { ConfirmedFillReader, StageFacts } from '#/review/stage-plan.service.ts'
import { readChangeFacts, type ChangeReads } from './change-reads.service.ts'
import { matchReadDigest, type MatchReadReceipt } from './match-receipts.service.ts'
import {
  insertListReadIntent,
  insertListReadResult,
  insertMatchFindingPage,
  insertMatchValidation,
  selectMatchValidations,
  type ListReadScope,
} from './match-validations.repository.ts'
import type { ManualConfig } from '#/review/authority.service.ts'

/** What preparation and approval need for Match's gate and their list reads. */
export interface MatchGateDeps {
  /** The Processing configuration Start uses to tell a batch's pipeline version. */
  processing?: ProcessingConfig
  /** InvenTree's list reads, bound to the configured target; none makes every read unavailable. */
  reader?: MatchReader
  /** The operator's confirmed key-parameter values for fill lots (the Records slice's reader). */
  confirmedFills?: ConfirmedFillReader
}

const LIST_READ_VERSION = 'bench-preparation-list-read/1'

/**
 * Whether the batch follows the `/7` pipeline, by the rule Start uses: its lead's sealed input
 * version, or the configuration's for a batch with no lead. Without a Processing profile there is
 * no Match step, and the gate doesn't apply.
 */
export async function matchPipelineActive(
  client: PoolClient,
  processing: ProcessingConfig | undefined,
  batchId: string,
) {
  if (!processing?.profileId) {
    return false
  }
  return (await batchInputVersion(client, processing, batchId)) === 'bench-intake-input/7'
}

/**
 * Preparation's first, locked step for a `/7` batch: each selected lot's settled Match outcome,
 * taken under its Match lock in lot order, or the issue that blocks it without a validation
 * search. Unselected lots are never looked at.
 */
export async function matchStandings(
  client: PoolClient,
  deps: MatchGateDeps,
  batchId: string,
  material: ManualMaterial,
  /** The selected Parts with any earlier run's output (`knownPartBindings`). */
  parts: readonly PartBinding[],
): Promise<{ standings: ValidationStanding[]; issues: ManualIssueDto[] }> {
  if (!(await matchPipelineActive(client, deps.processing, batchId))) {
    return { standings: [], issues: [] }
  }
  const effects = [...material.effects].sort((a, b) => (a.lot_id < b.lot_id ? -1 : 1))
  const standings: ValidationStanding[] = []
  const issues: ManualIssueDto[] = []
  for (const effect of effects) {
    const standing = await validationStanding(client, effect.lot_id, resolvedTarget(effect, parts))
    if ('refusal' in standing) {
      issues.push(issue(standing.refusal.code, standing.refusal.message, effect.lot_id))
    } else {
      standings.push(standing.standing)
    }
  }
  return { standings, issues }
}

type JournalOutcome = 'found' | 'empty' | 'unavailable'

/** One read's committed intent: its kind, named filters and page. */
export function listIntent(operation: MatchListOperation) {
  const { kind, ...rest } = operation
  const { limit, offset, ...filters } = rest as Record<string, unknown> & {
    limit?: number
    offset?: number
  }
  return {
    schema_version: LIST_READ_VERSION,
    read: kind,
    filters,
    page: limit === undefined ? null : { limit, offset: offset ?? 0 },
  }
}

function recordIntent(read: ReadOperation['kind'], pk: string) {
  return { schema_version: LIST_READ_VERSION, read, filters: { pk }, page: null }
}

/** A list read's retained receipt: how many rows matched and which this page brought. */
function listReceipt(result: MatchListResult<{ pk: string }>): {
  outcome: JournalOutcome
  receipt: Record<string, unknown>
} {
  if (result.kind !== 'found') {
    return { outcome: 'unavailable', receipt: { outcome: 'unavailable', reason: result.reason } }
  }
  const outcome = result.count === 0 && !result.rows.length ? 'empty' : 'found'
  return {
    outcome,
    receipt: { outcome, count: result.count, pks: result.rows.map((row) => row.pk) },
  }
}

function recordReceipt(result: MatchRecordResult<{ pk: string }>): {
  outcome: JournalOutcome
  receipt: Record<string, unknown>
} {
  if (result.kind === 'found') {
    return { outcome: 'found', receipt: { outcome: 'found', pk: result.value.pk } }
  }
  if (result.kind === 'not_found') {
    return { outcome: 'empty', receipt: { outcome: 'empty' } }
  }
  return { outcome: 'unavailable', receipt: { outcome: 'unavailable', reason: result.reason } }
}

/**
 * The list reader with every read journalled as a preparation target read: an intent committed
 * before the read and its result after, within the preparation's read budget. A read the budget
 * cuts short, or one asked for once it is spent, which is never sent, is retained as unavailable;
 * a list read's own timeout is at most the time left. `settled` waits for every result to be written, and
 * `anyUnavailable` says whether any read was unavailable.
 */
export function journalledReader(
  pool: Pool,
  reader: MatchReader,
  scope: ListReadScope,
  deadline: number,
) {
  const receipts: MatchReadReceipt[] = []
  let sequence = 0
  let unavailableReads = 0
  const pending = new Set<Promise<unknown>>()

  async function journal<T>(
    intent: Record<string, unknown>,
    /** Sends the read, given the milliseconds of budget left. */
    read: (remainingMs: number) => Promise<T>,
    receiptOf: (result: T) => { outcome: JournalOutcome; receipt: Record<string, unknown> },
    unavailable: T,
  ): Promise<T> {
    const intentId = randomUUID()
    const readSequence = ++sequence
    const bytes = Buffer.from(canonicalRecord(intent))
    await transaction(pool, (client) =>
      insertListReadIntent(client, intentId, scope, readSequence, bytes),
    )
    const refused = {
      outcome: 'unavailable' as const,
      receipt: { outcome: 'unavailable', reason: 'budget' },
    }
    let result: T = unavailable
    let receipt: { outcome: JournalOutcome; receipt: Record<string, unknown> } = refused
    // A read once the budget is spent is refused without being sent.
    const remainingMs = Math.floor(deadline - clock.now())
    if (remainingMs >= 1) {
      let cancelTimer: (() => void) | undefined
      const budget = new Promise<'budget'>((resolve) => {
        cancelTimer = clock.after(remainingMs, () => resolve('budget'))
      })
      try {
        const raced = await Promise.race([read(remainingMs), budget])
        if (raced !== 'budget') {
          result = raced
          receipt = receiptOf(raced)
        }
      } finally {
        cancelTimer?.()
      }
    }
    if (receipt.outcome === 'unavailable') {
      unavailableReads += 1
    }
    const receiptBytes = Buffer.from(canonicalRecord(receipt.receipt))
    await transaction(pool, (client) =>
      insertListReadResult(client, intentId, receipt, receiptBytes),
    )
    receipts[readSequence - 1] = {
      id: intentId,
      sequence: readSequence,
      intent: sha256(bytes).toString('hex'),
      outcome: receipt.outcome,
      result: sha256(receiptBytes).toString('hex'),
    }
    return result
  }

  function tracked<T>(work: Promise<T>) {
    pending.add(work)
    // Callers hold `work` and see its rejection; this derived promise only must not go unhandled.
    void work.finally(() => pending.delete(work)).catch(() => undefined)
    return work
  }

  /** One record read by PK, journalled as `read`. */
  function record<T extends { pk: string }>(
    read: ReadOperation['kind'],
    pk: string,
    send: () => Promise<MatchRecordResult<T>>,
  ) {
    return tracked(
      journal<MatchRecordResult<T>>(recordIntent(read, pk), send, recordReceipt, unavailableRecord),
    )
  }

  const unavailableList = { kind: 'unavailable', reason: 'transport' } as const
  const unavailableRecord = { kind: 'unavailable', reason: 'transport' } as const
  const journalled: MatchReader = {
    targetContextId: reader.targetContextId,
    list<K extends MatchListKind>(
      operation: Extract<MatchListOperation, { kind: K }>,
      timeoutMs?: number,
    ): Promise<MatchListResult<MatchRowsByKind[K]>> {
      return tracked(
        journal(
          listIntent(operation),
          (remainingMs) =>
            reader.list(operation, Math.min(timeoutMs ?? LIST_MAX_TIMEOUT_MS, remainingMs)),
          (result) => listReceipt(result as MatchListResult<{ pk: string }>),
          unavailableList as MatchListResult<MatchRowsByKind[K]>,
        ),
      )
    },
    category: (pk) => record('get_category', pk, () => reader.category(pk)),
    part: (pk) => record('get_part', pk, () => reader.part(pk)),
    stock: (pk) => record('get_stock', pk, () => reader.stock(pk)),
    partFlags: (pk) => record('get_part', pk, () => reader.partFlags(pk)),
    template: (pk) => record('get_parameter_template', pk, () => reader.template(pk)),
    company: (pk) => record('get_company', pk, () => reader.company(pk)),
  }
  return {
    reader: journalled,
    digest: () => matchReadDigest(receipts),
    async settled() {
      while (pending.size) {
        await Promise.allSettled([...pending])
      }
    },
    /** Whether any read so far was unavailable: the validation can't stand on what it read. */
    anyUnavailable() {
      return unavailableReads > 0
    },
  }
}

/** One lot's pass 3: the outcome it ran from, what it found and its findings. */
export interface LotValidation {
  readDigest: string
  standing: ValidationStanding
  search: ValidationSearch
  findings: ValidationFinding[]
  /**
   * What the plan does with the lot, from its outcome and what pass 3 read of its target; null
   * when a read it needs was unavailable.
   */
  stage: StageFacts | null
}

/** Rows a key parameter read takes, the transport's largest page. */
const PARAMETER_PAGE = 100

/**
 * The Part's parameter rows, read as a journalled preparation read and proved complete
 * (`proveCompleteList`), or undefined when the read fails, the budget is spent or the list can't
 * be proved complete.
 */
export async function parameterRows(reader: MatchReader, part: string, deadline: number) {
  const left = Math.floor(deadline - clock.now())
  if (left < 1) {
    return undefined
  }
  const read = await reader.list(
    { kind: 'list_part_parameters', part, limit: PARAMETER_PAGE, offset: 0 },
    Math.min(left, 5000),
  )
  if (read.kind !== 'found') {
    return undefined
  }
  const proof = proveCompleteList([read], { model: PART_PARAMETER_MODEL, id: part })
  return proof.kind === 'complete' ? proof.rows : undefined
}

/** What the plan does with a lot: a new Part for a clear verdict or New Part, else its decision. */
export function decisionOf(standing: Pick<ValidationStanding, 'outcome'>): StageFacts['decision'] {
  const basis = standing.outcome.basis
  return basis.kind === 'decision' &&
    (basis.decision === 'add_stock' || basis.decision === 'fill_gaps')
    ? basis.decision
    : 'new_part'
}

/**
 * The lot's plan facts: its decision, and pass 3's read of the Part it adds stock to. For a fill
 * lot, the key parameters that Part lacks are read with their rows, so a fill knows whether it
 * creates a value or fills an empty row; when those rows can't be read in full, there are no
 * facts to plan from.
 */
async function stageFactsOf(
  standing: ValidationStanding,
  search: ValidationSearch,
  reader: MatchReader | undefined,
  deadline: number,
): Promise<StageFacts | null> {
  const decision = decisionOf(standing)
  const found =
    Array.isArray(search.candidates) && standing.targetPartPk !== null
      ? search.candidates.find(
          (candidate) => candidate.kind === 'part' && candidate.part.pk === standing.targetPartPk,
        )
      : undefined
  let target: StageFacts['target'] = null
  // The operator's chosen Part was read by PK, not searched: adding stock fills nothing, and
  // only a Part the read found with an image counts as having one.
  if (typeof search.chosenPart === 'object') {
    // Only the image is read: an add-stock plan depends on nothing else.
    target = {
      pk: search.chosenPart.pk,
      image: search.chosenPart.has_image ? 'present' : 'absent',
      datasheet: 'unknown',
      parameters: { state: 'unknown' },
    }
  }
  if (found && found.kind === 'part') {
    const templates = found.missing.flatMap((missing) =>
      missing.kind === 'parameter' ? [missing.template] : [],
    )
    // Match couldn't read the Part's category mappings: which parameters it lacks is unknown.
    const parametersKnown = found.parameters_known
    const fills = decision === 'fill_gaps' && parametersKnown && templates.length > 0
    let rows: { pk: string; template: string; data: string }[] = []
    if (fills) {
      const read = reader ? await parameterRows(reader, found.part.pk, deadline) : undefined
      if (!read) {
        return null
      }
      for (const template of templates) {
        const current = read.filter((row) => row.template === template)
        if (current.length > 1 || current.some((row) => row.data.trim() !== '')) {
          return null
        }
      }
      rows = read
    }
    target = {
      pk: found.part.pk,
      image: found.part.has_image ? 'present' : 'absent',
      datasheet: found.missing.some((missing) => missing.kind === 'datasheet')
        ? 'absent'
        : 'present',
      parameters: parametersKnown
        ? {
            state: 'known',
            missing: templates.map((template) => ({
              template,
              row:
                rows.find((row) => row.template === template && row.data.trim() === '')?.pk ?? null,
            })),
          }
        : { state: 'unknown' },
    }
  }
  return {
    decision,
    decided: decidedTarget(standing),
    target,
    outcome_revision: standing.pin.outcomeRevision.toString(),
    identity_revision: standing.pin.identityRevision.toString(),
  }
}

/**
 * Pass 3 for each standing, outside any lock, within the preparation's read budget. Each lot's
 * reads are journalled under its own sequence; Match's state is read only.
 */
export async function runValidations(
  pool: Pool,
  deps: MatchGateDeps,
  scope: { batchId: string; commandId: string },
  standings: readonly ValidationStanding[],
  deadline: number,
  /** What each lot's confirmed changes to its existing Part need read. */
  changes: ReadonlyMap<string, ChangeReads> = new Map(),
): Promise<LotValidation[]> {
  const validations: LotValidation[] = []
  for (const standing of standings) {
    const journal = deps.reader
      ? journalledReader(
          pool,
          deps.reader,
          { ...scope, subjectKind: 'lot', subjectId: standing.lotId },
          deadline,
        )
      : undefined
    let search: ValidationSearch
    let stage: StageFacts | null
    let incomplete: boolean
    try {
      search = await validationSearch(pool, deps.processing!, journal?.reader, standing, deadline)
      stage = await stageFactsOf(standing, search, journal?.reader, deadline)
      // Any read pass 3 couldn't complete, a follow-up read included, leaves it unavailable.
      incomplete = stage === null || journal?.anyUnavailable() === true
      // Read even then, since each says by name what blocks a change. A failed read here blocks only
      // the change it is for.
      const reads = changes.get(standing.lotId)
      if (stage && reads) {
        stage = {
          ...stage,
          changes: await readChangeFacts(journal?.reader, reads, deadline),
        }
      }
    } finally {
      await journal?.settled()
    }
    const findings = validationFindings(standing, search)
    if (incomplete && !findings.some((finding) => finding.kind === 'unavailable')) {
      findings.push({ kind: 'unavailable' })
    }
    validations.push({
      standing,
      search,
      findings,
      stage,
      readDigest: journal?.digest() ?? matchReadDigest([]),
    })
  }
  return validations
}

/** Characters of a Part's name an issue quotes, within the issue message's 256. */
const QUOTED_NAME_CHARACTERS = 80

function quoted(name: string) {
  const characters = [...name]
  return characters.length > QUOTED_NAME_CHARACTERS
    ? `${characters.slice(0, QUOTED_NAME_CHARACTERS - 1).join('')}…`
    : name
}

/** One issue for every Part the outcome didn't cover, naming the first. */
function partsNotCoveredIssue(lotId: string, names: readonly string[]) {
  const more = names.length - 1
  const subject =
    more > 0
      ? `InvenTree Part ${quoted(names[0])} and ${more} more now match this lot, and its Match outcome didn’t cover them.`
      : `InvenTree Part ${quoted(names[0])} now matches this lot, and its Match outcome didn’t cover it.`
  return issue('match_part_not_covered', `${subject} Decide again in the Match step.`, lotId)
}

/** One issue for every stock item the decision didn't cover. */
function stockNotCoveredIssue(lotId: string, count: number) {
  const items = count === 1 ? 'a stock item' : `${count} stock items`
  return issue(
    'match_stock_not_covered',
    `InvenTree has ${items} with this lot’s batch code that its Match decision didn’t cover. Decide again in the Match step.`,
    lotId,
  )
}

/**
 * The issues a lot's findings raise, one per kind, so a blocked response stays within its bound
 * however many Parts or stock items pass 3 found; the recorded findings keep each one.
 */
function findingIssues(lotId: string, findings: readonly ValidationFinding[]) {
  const issues: ManualIssueDto[] = []
  const raised = new Set<ValidationFinding['kind']>()
  for (const finding of findings) {
    if (raised.has(finding.kind)) {
      continue
    }
    raised.add(finding.kind)
    if (finding.kind === 'part_not_covered') {
      const names = findings.flatMap((item) => (item.kind === finding.kind ? [item.name] : []))
      issues.push(partsNotCoveredIssue(lotId, names))
    } else if (finding.kind === 'stock_not_covered') {
      const count = findings.filter((item) => item.kind === finding.kind).length
      issues.push(stockNotCoveredIssue(lotId, count))
    } else {
      issues.push(findingIssue(lotId, finding))
    }
  }
  return issues
}

/** The issue a finding raises; an earlier approval names its run only when it is readable. */
function findingIssue(lotId: string, finding: ValidationFinding): ManualIssueDto {
  switch (finding.kind) {
    case 'part_not_covered':
      return partsNotCoveredIssue(lotId, [finding.name])
    case 'stock_not_covered':
      return stockNotCoveredIssue(lotId, 1)
    case 'target_not_found':
      return issue(
        'match_target_not_found',
        'Match no longer finds the Part this lot was decided for under its identifiers. Decide again in the Match step.',
        lotId,
      )
    case 'contribution':
      return finding.hit.readable
        ? issue(
            'match_contribution_approved',
            `An earlier run already approved this lot’s original contribution (its stock: ${finding.hit.stock.replace('_', ' ')}). Inspect that run; stock is never replenished.`,
            lotId,
            finding.hit.run_id,
          )
        : issue(
            'match_contribution_approved',
            'This lot’s original contribution was already approved.',
            lotId,
          )
    case 'unavailable':
      return issue(
        'match_validation_unavailable',
        'Match’s check of InvenTree couldn’t be completed. No executable preparation was created; prepare again.',
        lotId,
      )
    case 'unsearchable':
      return issue(
        'match_validation_unsearchable',
        'This lot has nothing Match can search InvenTree with. Decide it as a new Part, or give it identifiers.',
        lotId,
      )
  }
}

function resultOf(findings: readonly ValidationFinding[], changed: boolean) {
  if (findings.some((finding) => finding.kind === 'unavailable')) {
    return 'unavailable' as const
  }
  return findings.length || changed ? ('blocked' as const) : ('passed' as const)
}

/**
 * Preparation's publication step: under each lot's Match lock again, checks the Match state the
 * validation ran from is still the lot's, records each lot's validation with its local
 * contribution-history result, and returns the issues its findings raise.
 */
export async function publishValidations(
  client: PoolClient,
  config: ManualConfig,
  scope: { batchId: string; commandId: string },
  validations: readonly LotValidation[],
): Promise<ManualIssueDto[]> {
  const issues: ManualIssueDto[] = []
  for (const validation of validations) {
    const lotId = validation.standing.lotId
    const changed = await pinnedValidationRefusal(client, lotId, validation.standing.pin)
    if (changed) {
      issues.push(
        issue(
          'match_changed',
          'Match’s state for this lot changed while preparation was checking it. Prepare again.',
          lotId,
        ),
      )
    }
    issues.push(...findingIssues(lotId, validation.findings))
    const local = Buffer.from(
      canonicalRecord({
        kind: 'contribution_history',
        approvals: validation.search.approvals.map((approval) => ({
          run_id: approval.runId,
          ...(approval.readable
            ? {
                readable: true,
                confirmed_stock: approval.confirmedStock,
                uncertain: approval.uncertain,
              }
            : { readable: false }),
        })),
      }),
    )
    let findings = Buffer.from(
      canonicalRecord({
        findings: validation.findings,
        changed: changed ?? null,
        stage: validation.stage,
        read_digest: validation.readDigest,
      }),
    )
    // Keep small validations in their original format. Oversized findings are retained in
    // ordered immutable pages, together with their validation in this transaction.
    const pages: Buffer[] = []
    if (findings.length > 65536) {
      const contents = Buffer.from(canonicalRecord(validation.findings))
      for (let offset = 0; offset < contents.length; offset += 65536) {
        pages.push(contents.subarray(offset, offset + 65536))
      }
      findings = Buffer.from(
        canonicalRecord({
          finding_pages: pages.length,
          finding_count: validation.findings.length,
          findings_digest: sha256(contents).toString('hex'),
          changed: changed ?? null,
          stage: validation.stage,
          read_digest: validation.readDigest,
        }),
      )
    }
    const pin = validation.standing.pin
    await insertMatchValidation(
      client,
      scope,
      lotId,
      validation,
      resultOf(validation.findings, changed !== null),
      pin,
      local,
      findings,
    )
    for (const [index, page] of pages.entries()) {
      await insertMatchFindingPage(client, scope, lotId, index + 1, page)
    }
  }
  return redactRuns(client, config, issues)
}

/**
 * Approval's check that each `/7` lot's stock still goes where its validation's outcome decided,
 * by the rule preparation applies (`targetAgrees` on `resolvedTarget`), now that earlier runs'
 * outputs are read again.
 */
export function requireTargetsAgree(
  facts: ReadonlyMap<string, StageFacts>,
  material: ManualMaterial,
  parts: readonly PartBinding[],
) {
  for (const effect of material.effects) {
    const decided = facts.get(effect.lot_id)?.decided
    if (decided && !targetAgrees(decided, resolvedTarget(effect, parts))) {
      fail('match_target_disagrees', 409)
    }
  }
}

/**
 * Approval's Match check for a `/7` batch, by the pipeline rule Start uses now: each selected lot
 * needs this preparation's recorded successful validation, and the Match state it pinned must
 * still be the lot's, checked under the lot's Match lock. A preparation made before the batch
 * followed `/7` has none, and is refused.
 */
export async function requireMatchValidations(
  client: PoolClient,
  deps: MatchGateDeps,
  batchId: string,
  prepareCommandId: string,
  lotIds: readonly string[],
): Promise<Map<string, StageFacts>> {
  const facts = new Map<string, StageFacts>()
  if (!(await matchPipelineActive(client, deps.processing, batchId))) {
    return facts
  }
  const rows = await selectMatchValidations(client, batchId, prepareCommandId)
  for (const lotId of [...lotIds].sort()) {
    const recorded = rows.find((row) => row.lotId === lotId)
    if (!recorded || recorded.result !== 'passed') {
      fail('match_validation_required', 409)
    }
    verifyBytes(recorded.localBytes, recorded.localDigest)
    verifyBytes(recorded.findingsBytes, recorded.findingsDigest)
    const refusal = await pinnedValidationRefusal(client, lotId, {
      generation: recorded.searchGeneration,
      identityRevision: recorded.identityRevision,
      outcomeRevision: recorded.outcomeRevision,
    })
    if (refusal) {
      fail(refusal, 409)
    }
    const recordedFindings = strictJson(recorded.findingsBytes.toString('utf8')) as {
      stage: StageFacts
    }
    facts.set(lotId, recordedFindings.stage)
  }
  return facts
}
