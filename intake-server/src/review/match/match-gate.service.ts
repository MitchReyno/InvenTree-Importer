import { clock } from '#/time/clock.ts'
import type { Pool, PoolClient } from 'pg'
import type { ManualIssueDto } from '@invimport/contracts'
import { canonicalRecord, strictJson } from '@invimport/contracts/json'
import { sha256, verifyBytes } from '#/db/authority.ts'
import { fail, failDamaged } from '#/capture/model.ts'
import type { MatchListResult, MatchReader, MatchRowsByKind } from '#/inventory/match-reads.ts'
import type { OrderReader } from '#/inventory/order-reads.ts'
import type { MatchRecordResult } from '#/inventory/read-replies.ts'
import {
  LIST_MAX_TIMEOUT_MS,
  type MatchListKind,
  type MatchListOperation,
  type ReadOperation,
} from '#/inventory/transport.ts'
import { proveCompleteList } from '#/inventory/complete-list.ts'
import { PART_PARAMETER_MODEL } from '#/inventory/match-reads.ts'
import type { ProcessingConfig } from '#/processing/attempts/attempts.service.ts'
import {
  pinnedValidationRefusal,
  targetInactive,
  validationFindings,
  validationSearch,
  validationStanding,
  type ValidationFinding,
  type ValidationSearch,
  type ValidationStanding,
} from '#/processing/match/validation.service.ts'
import { issue, type ManualMaterial } from '#/review/model.ts'
import { resolvedTarget } from '#/review/resolved-target.ts'
import {
  listIntent,
  listReceipt,
  readJournal,
  recordIntent,
  recordReceipt,
} from '#/review/read-journal.service.ts'
import type { PartBinding } from '#/execution/effects/effects-plan.ts'
import { targetAgrees } from '@invimport/contracts'
import { redactRuns } from '#/review/run-access.service.ts'
import type { ConfirmedFillReader, StageFacts } from '#/review/stage-plan.service.ts'
import { readChangeFacts, type ChangeReads } from './change-reads.service.ts'
import { matchReadDigest } from './match-receipts.service.ts'
import {
  insertMatchFindingPage,
  insertMatchValidation,
  selectMatchValidations,
  selectSubjectListReads,
  type ListReadScope,
} from './match-validations.repository.ts'
import type { ManualConfig } from '#/review/authority.service.ts'

/** What preparation and approval need for Match's gate and their list reads. */
export interface MatchGateDeps {
  /** The Processing configuration; without a profile there is no Match step. */
  processing?: ProcessingConfig
  /** InvenTree's list reads, bound to the configured target; none makes every read unavailable. */
  reader?: MatchReader
  /** InvenTree's purchase orders, bound the same way. */
  orders?: OrderReader
  /** The operator's confirmed key-parameter values for fill lots (the Records slice's reader). */
  confirmedFills?: ConfirmedFillReader
}

/**
 * Preparation's first, locked step for a batch: each selected lot's settled Match outcome,
 * taken under its Match lock in lot order, or the issue that blocks it without a validation
 * search. Unselected lots are never looked at.
 */
export async function matchStandings(
  client: PoolClient,
  deps: MatchGateDeps,
  material: ManualMaterial,
  /** The selected Parts with any earlier run's output (`knownPartBindings`). */
  parts: readonly PartBinding[],
): Promise<{ standings: ValidationStanding[]; issues: ManualIssueDto[] }> {
  // TODO(#1455): only test fixtures have no Processing profile, and they skip Match here.
  if (!deps.processing?.profileId) {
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

/**
 * One preparation's list reads for one kind of subject, in each subject's order. It fails when one
 * is altered or has no answer.
 */
export async function answeredReads(
  client: PoolClient,
  { batchId, commandId, subjectKind }: Omit<ListReadScope, 'subjectId'>,
) {
  const reads = await selectSubjectListReads(client, batchId, commandId, subjectKind)
  for (const read of reads) {
    if (read.outcome === null || read.outcome === 'unavailable') {
      failDamaged('retained_preparation_corrupt')
    }
    verifyBytes(read.intentBytes, read.intentDigest)
    verifyBytes(read.receiptBytes!, read.receiptDigest!)
    const receipt = strictJson(read.receiptBytes!.toString('utf8')) as { outcome?: unknown }
    if (receipt.outcome !== read.outcome) {
      failDamaged('retained_preparation_corrupt')
    }
  }
  return reads
}

/** The list reader with every read journalled; a list's own timeout is at most the time left. */
export function journalledReader(
  pool: Pool,
  reader: MatchReader,
  scope: ListReadScope,
  deadline: number,
) {
  const journal = readJournal(pool, scope, deadline)

  /** One record read by PK, journalled as `read`. */
  function record<T extends { pk: string }>(
    read: ReadOperation['kind'],
    pk: string,
    send: () => Promise<MatchRecordResult<T>>,
  ) {
    return journal.read<MatchRecordResult<T>>(
      recordIntent(read, pk),
      send,
      recordReceipt,
      unavailableRecord,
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
      return journal.read(
        listIntent(operation),
        (remainingMs) =>
          reader.list(operation, Math.min(timeoutMs ?? LIST_MAX_TIMEOUT_MS, remainingMs)),
        (result) => listReceipt(result as MatchListResult<{ pk: string }>),
        unavailableList as MatchListResult<MatchRowsByKind[K]>,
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
    digest: () => matchReadDigest(journal.receipts()),
    settled: journal.settled,
    anyUnavailable: journal.anyUnavailable,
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
  const inactive = targetInactive(search, standing.targetPartPk) ? { inactive: true as const } : {}
  // The operator's chosen Part was read by PK, not searched: adding stock fills nothing, and
  // only a Part the read found with an image counts as having one.
  if (typeof search.chosenPart === 'object') {
    // Only the image is read: an add-stock plan depends on nothing else.
    target = {
      pk: search.chosenPart.pk,
      ...inactive,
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
      ...inactive,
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
    decided: standing.decided,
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
        'Match no longer finds the Part this lot was decided for. Check again in the Match step.',
        lotId,
      )
    case 'target_inactive':
      return issue(
        'match_target_inactive',
        'InvenTree now marks the Part this lot was decided for as inactive. Check again in the Match step.',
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
 * Approval's check that each lot's stock still goes where its validation's outcome decided,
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

/** The plan facts recorded with a lot's validation, as approval rebuilds the plan from them. */
function stageOf(recorded: { findingsBytes: Buffer; findingsDigest: Buffer }) {
  verifyBytes(recorded.findingsBytes, recorded.findingsDigest)
  const { stage } = strictJson(recorded.findingsBytes.toString('utf8')) as { stage: StageFacts }
  return stage
}

/** The Parts a preparation adds stock to that InvenTree marked as inactive when it was prepared. */
export async function inactiveTargets(
  client: PoolClient,
  batchId: string,
  prepareCommandId: string,
) {
  const rows = await selectMatchValidations(client, batchId, prepareCommandId)
  return new Set(
    rows.flatMap((row) => {
      const target = stageOf(row)?.target
      return target?.inactive ? [target.pk] : []
    }),
  )
}

/**
 * Approval's Match check: each selected lot needs this preparation's recorded successful
 * validation, and the Match state it pinned must still be the lot's, checked under the lot's
 * Match lock.
 */
export async function requireMatchValidations(
  client: PoolClient,
  deps: MatchGateDeps,
  batchId: string,
  prepareCommandId: string,
  lotIds: readonly string[],
): Promise<Map<string, StageFacts>> {
  const facts = new Map<string, StageFacts>()
  // TODO(#1455): only test fixtures have no Processing profile, and they skip Match here.
  if (!deps.processing?.profileId) {
    return facts
  }
  const rows = await selectMatchValidations(client, batchId, prepareCommandId)
  for (const lotId of [...lotIds].sort()) {
    const recorded = rows.find((row) => row.lotId === lotId)
    if (!recorded || recorded.result !== 'passed') {
      fail('match_validation_required', 409)
    }
    verifyBytes(recorded.localBytes, recorded.localDigest)
    const stage = stageOf(recorded)
    const refusal = await pinnedValidationRefusal(client, lotId, {
      generation: recorded.searchGeneration,
      identityRevision: recorded.identityRevision,
      outcomeRevision: recorded.outcomeRevision,
    })
    if (refusal) {
      fail(refusal, 409)
    }
    facts.set(lotId, stage)
  }
  return facts
}
