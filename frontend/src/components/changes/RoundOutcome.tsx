import styled from 'styled-components'
import {
  Banner,
  Heading,
  Link,
  Panel,
  Paragraph,
  Small,
  Button,
  DebugDetails,
} from '#/components/ui'
import { Field } from '#/forms'
import type {
  CaptureSnapshotDto,
  ManualRunDto,
  PartOutputDto,
  SupportedEffectResultDto,
} from '@invimport/contracts'
import {
  effectTitle,
  heldBack,
  isCatalogueCreate,
  partNeverMade,
  stockNeverAdded,
  written,
} from '#/changes/catalogue-results'
import { changedPart, isPartChange, neededPart } from '#/changes/existing-part-results'
import { heldRecords, waitingText } from '#/changes/catalogue-holds'
import { approvalDestination, type ApprovalTarget } from '#/header/approval-target'
import type { RunRecoverySelection } from '#/manual/types'
import { batchHref } from '#/navigation/batch-route'
import { draftHref } from '#/records/catalogue-drafts'
import { color, space } from '#/theme/generated/tokens'
import { AttachmentOutcome } from './AttachmentOutcome'
import { EffectOutcome } from './EffectOutcome'
import { PartAttachments } from './PartAttachments'

interface Props {
  batch: CaptureSnapshotDto
  run: ManualRunDto
  /** Every round of the batch, since one can use what another made. */
  runs: readonly ManualRunDto[]
  busy: boolean
  command: (
    run: ManualRunDto,
    action: 'start' | 'cancel' | 'recover',
    selection?: RunRecoverySelection,
  ) => void
  targetUrl: string | null
  /** Names where to look after a lost create; the round's own plan decides what is said. */
  writesTo?: ApprovalTarget
}

type StockLine = ManualRunDto['operations'][number]

/** Plans before `/4` find a stock create whose reply was lost by its import reference. */
const IMPORT_REFERENCE_PLANS: ReadonlySet<ManualRunDto['capability']> = new Set([
  'owned-fake-stock/1',
  'owned-fake-media/1',
  'owned-fake-effects/1',
  'owned-fake-effects/2',
  'owned-fake-effects/3',
] as const)

/**
 * Plans since `/5` follow a deleted category, template or company to what names it
 * (`namedCatalogueRecords`), whether or not the round creates any.
 */
const CATALOGUE_PLANS: ReadonlySet<ManualRunDto['capability']> = new Set([
  'owned-fake-effects/5',
  'inventree-effects/2',
] as const)

/** Plans since `/4` have no import reference to search by, and a run that doesn't name its plan claims none. */
function checksByImportReference(run: ManualRunDto) {
  return IMPORT_REFERENCE_PLANS.has(run.capability)
}

/**
 * A stock create since `/4` whose reply was lost: nothing can find the item (the intake barcode is
 * linked only after the create), so the operator is told what to look for.
 */
function lostCreate(operation: StockLine, writesTo: ApprovalTarget | undefined) {
  const where =
    operation.part_label && operation.location_label
      ? `a stock item of ${operation.part_label} in ${operation.location_label}`
      : 'a stock item of its Part in its location'
  return `It isn’t known whether ${operation.lot_label} was added to ${approvalDestination(writesTo)}. Look there for ${where}. It is never created again.`
}

/** What a stock line whose create may have landed says. */
function uncertainStock(run: ManualRunDto, operation: StockLine, writesTo?: ApprovalTarget) {
  if (checksByImportReference(run)) {
    return `${operation.lot_label}’s result isn’t known yet; it is checked by its import reference. It is never created again.`
  }
  if (operation.remote_pk) {
    return `${operation.lot_label}’s result isn’t known yet. It is never created again.`
  }
  return lostCreate(operation, writesTo)
}

/** Why a round needs checking. */
function recoveryNote(run: ManualRunDto) {
  if (heldByRefusal(run)) {
    return 'InvenTree refused a value in this round, so nothing was created for it. The round stays open and holds this batch’s source, so a corrected value cannot be sent yet.'
  }
  return 'InvenTree may have made a change this round hasn’t confirmed, or the original physical owner may still be active. Nothing is created again.'
}

type WaitReason = NonNullable<ManualRunDto['dispatch_waiting']>

/** What a queued dispatch starts: the round, or a request on a round that needs checking. */
type Starts = 'round' | 'request'

const WAITING: Record<WaitReason, (starts: Starts, writesTo?: ApprovalTarget) => string> = {
  writer_identity_changed: (starts, writesTo) => {
    const writer = writesTo?.writer ?? 'the designated writer'
    return `The runner’s InvenTree token didn’t identify as ${writer}, so nothing is sent. The ${starts} starts once the runner is restarted with ${writer}’s token.`
  },
  writer_identity_unreadable: (starts, writesTo) => {
    const destination = approvalDestination(writesTo)
    return `The runner couldn’t confirm with ${destination} whose token it holds, so nothing is sent. Possible causes: ${destination} isn’t answering, it refused the token, or its reply couldn’t be read. The runner keeps checking and starts the ${starts} once the check passes; a new token takes effect when the runner restarts.`
  },
}

const STATES: Record<ManualRunDto['state'], string> = {
  queued: 'Approved, waiting to be queued',
  // TODO(#1211): an inspection of an unfinished round is `running` too, so it and the strip say adding.
  running: 'Adding to InvenTree',
  stopping: 'Stopping',
  settled_complete: 'Added',
  settled_incomplete: 'Stopped before every record was added',
  recovery_required: 'Needs checking',
}

const dispatchActive = (run: ManualRunDto) =>
  run.dispatch_state === 'queued' || run.dispatch_state === 'running'

/**
 * A request on a round that needs checking, queued or under way: a check, a barcode resend or
 * settle, or an apply whose create reply is outstanding. The journal still needs checking while
 * the runner holds the request's dispatch, so nothing here says which it is.
 */
export const activeRequest = (run: ManualRunDto) =>
  run.state === 'recovery_required' && dispatchActive(run)

/** The round's status line: a queued round says what it waits for, a revoked one that it stops. */
export function roundStatus(run: ManualRunDto) {
  if (activeRequest(run) && run.dispatch_state === 'running') {
    return 'The runner is working on this round'
  }
  if (run.dispatch_state !== 'queued') {
    return STATES[run.state]
  }
  if (run.state === 'stopping') {
    return 'Cancelling; nothing more is sent'
  }
  const queued = activeRequest(run) ? 'Request queued' : 'Queued'
  if (run.dispatch_waiting) {
    return `${queued}, waiting for the writer check`
  }
  if (run.state === 'queued' || activeRequest(run)) {
    return `${queued} for the supervised runner`
  }
  return STATES[run.state]
}

export const activeRun = (run: ManualRunDto) =>
  activeRequest(run) ||
  (['queued', 'running', 'stopping'].includes(run.state) && run.dispatch_state !== 'not_requested')

const PART_VALUES = new Set(['create_part', 'parameter', 'manufacturer', 'supplier'])

/** Values InvenTree refused as invalid; no record came of them. */
export function refused(run: ManualRunDto) {
  return (run.supported_effects ?? []).filter((effect) => effect.rejected === true)
}

const refusedStock = (run: ManualRunDto, operationKey: string) =>
  refused(run).some(
    (effect) => effect.kind === 'create_stock' && effect.operation_key === operationKey,
  )

/** A stock line whose item InvenTree gave, but which was deleted before it was confirmed. */
const stockItemDeleted = (run: ManualRunDto, operationKey: string) =>
  (run.supported_effects ?? []).some(
    (effect) => effect.operation_key === operationKey && effect.conflict === 'own_record_missing',
  )

/** A stock line never sent, whose Part or location was deleted in InvenTree. */
const stockTargetDeleted = (run: ManualRunDto, operationKey: string) =>
  (run.supported_effects ?? []).some(
    (effect) => effect.operation_key === operationKey && effect.target_deleted === true,
  )

/** Parts never sent, whose category or another record they need was deleted in InvenTree. */
const partsRuledOut = (run: ManualRunDto) =>
  (run.supported_effects ?? [])
    .filter((effect) => effect.kind === 'create_part' && effect.target_deleted === true)
    .map((effect) => effect.operation_key)

/** Why a stock line will never be added. A result doesn't say which Part its line is of. */
function stockRuledOut(run: ManualRunDto) {
  const needed = partsRuledOut(run).length
    ? 'its Part, a location it needs, or a record its Part needs,'
    : 'its Part, or a location it needs,'
  return `Not added: ${needed} was deleted in InvenTree.`
}

/** What a stock line with no item says, given the changed records that hold it, if any. */
function notAdded(run: ManualRunDto, operation: StockLine, held: readonly string[] | undefined) {
  if (stockItemDeleted(run, operation.operation_key)) {
    return `Stock item ${operation.remote_pk} was deleted in InvenTree. It is never created again.`
  }
  if (stockTargetDeleted(run, operation.operation_key)) {
    return stockRuledOut(run)
  }
  return held ? waitingText(held, 'Not added') : 'Not added yet'
}

/** Results not known yet, leaving out refusals and stock creates counted twice. */
export function uncertain(run: ManualRunDto) {
  return (
    run.operations.filter(
      (value) => value.certainty === 'unknown' && !refusedStock(run, value.operation_key),
    ).length +
    (run.supported_effects ?? []).filter(
      (value) => value.kind !== 'create_stock' && value.certainty === 'unknown' && !value.rejected,
    ).length +
    (run.attachments ?? []).filter((value) => value.certainty === 'unknown').length
  )
}

/** Unfinished work the operator can act on: checks, refusals, stops, resumes and repairs. */
export function needsAttention(run: ManualRunDto) {
  return (
    uncertain(run) > 0 ||
    refused(run).length > 0 ||
    run.state === 'recovery_required' ||
    run.state === 'settled_incomplete' ||
    run.operations.some((operation) => operation.recovery_allowed) ||
    // TODO(#1401): a confirmed record's optional check counts too, so finished rounds are listed.
    (run.supported_effects ?? []).some((effect) => Boolean(effect.recovery_action)) ||
    (run.attachments ?? []).some(
      (attachment) =>
        Boolean(attachment.recovery_action) || attachment.verification === 'missing_or_changed',
    )
  )
}

/** A round that needs checking only because InvenTree refused something. */
const heldByRefusal = (run: ManualRunDto) =>
  run.state === 'recovery_required' && refused(run).length > 0 && uncertain(run) === 0

export function roundSummary(run: ManualRunDto) {
  const added = run.confirmed_stock_ids.length
  if (heldByRefusal(run)) {
    return 'InvenTree refused a value'
  }
  if (run.state === 'recovery_required' || run.effect_certainty === 'unknown') {
    return 'needs checking'
  }
  if (run.state === 'queued' && run.dispatch_state === 'not_requested') {
    return 'waiting to be queued'
  }
  if (run.state === 'settled_incomplete') {
    return `stopped, ${added} stock ${added === 1 ? 'item' : 'items'} added`
  }
  if (run.state === 'settled_complete') {
    return `${added} stock ${added === 1 ? 'item' : 'items'} added`
  }
  return roundStatus(run).toLowerCase()
}

function TargetLink({
  base,
  path,
  children,
}: {
  base: string | null
  path: string
  children: string
}) {
  return base ? <Link href={`${base}${path}`}>{children}</Link> : <>{children}</>
}

/** Approved, with nothing queued for the runner yet. */
const neverStarted = (run: ManualRunDto) =>
  run.state === 'queued' && run.dispatch_state === 'not_requested'

function partStatus(
  run: ManualRunDto,
  output: PartOutputDto,
  base: string | null,
  held: readonly string[] | undefined,
) {
  if (refused(run).some((effect) => effect.operation_key === output.operation_key)) {
    return 'InvenTree refused this Part, so it was not created.'
  }
  if (output.deleted) {
    return `Part ${output.remote_pks[0]} was deleted in InvenTree. It is never created again.`
  }
  if (output.usable) {
    return (
      <>
        <TargetLink base={base} path={`web/part/${output.remote_pks[0]}/`}>
          {`Part ${output.remote_pks[0]}`}
        </TargetLink>{' '}
        is ready
      </>
    )
  }
  if (partsRuledOut(run).includes(output.operation_key)) {
    return 'Not created, and never will be: its category, or another record it needs, was deleted in InvenTree.'
  }
  if (output.certainty === 'none' && held) {
    return waitingText(held, 'Not created')
  }
  if (output.certainty === 'none') {
    return neverStarted(run) ? 'Will be created once this round is queued' : 'Not created yet'
  }
  if (output.certainty === 'unknown') {
    return 'Its result isn’t known yet; it is never created again.'
  }
  // A confirmed Part that isn't usable failed its latest inspection (`recordUsable`).
  const inspection =
    output.verification === 'unavailable' ? 'couldn’t read it' : 'found it missing or changed'
  return `Part ${output.remote_pks[0]} was created, but its latest inspection ${inspection}. It is never created again.`
}

/** The existing Part a change is on, linked where the deployment's InvenTree address is known. */
function partOf(effect: SupportedEffectResultDto, batch: CaptureSnapshotDto, base: string | null) {
  const part = changedPart(effect, batch)
  return part && { name: part.name, href: base ? `${base}web/part/${part.pk}/` : undefined }
}

/** Whether a change to an existing Part was ruled out, so what was confirmed can be looked at. */
const changeRefused = (effect: SupportedEffectResultDto) =>
  isPartChange(effect) && Boolean(effect.conflict || effect.dependency_conflict)

/**
 * Where a refused value is set: its Part record, draft or lot in Review, or a draft in Capture;
 * nowhere for a catalogue draft retired since.
 */
// TODO(#1252): a refused gaps fill or Part image falls through to Capture.
function fixPlace(batch: CaptureSnapshotDto, effect: SupportedEffectResultDto) {
  if (!effect.rejected && !changeRefused(effect)) {
    return undefined
  }
  if (isCatalogueCreate(effect)) {
    const href = draftHref(batch, effect.part_subject_id)
    return href ? { place: 'Review' as const, href } : undefined
  }
  if (effect.kind === 'create_stock') {
    const lot = { tab: 'review', view: 'lots', lotId: effect.part_subject_id } as const
    return { place: 'Review' as const, href: batchHref(batch.id, lot) }
  }
  if (PART_VALUES.has(effect.kind) || isPartChange(effect) || effect.kind === 'part_attachment') {
    const href = batchHref(batch.id, {
      tab: 'review',
      view: 'records',
      recordType: 'part',
      recordId: effect.part_subject_id,
    })
    return { place: 'Review' as const, href }
  }
  return { place: 'Capture' as const, href: batchHref(batch.id, { tab: 'capture' }) }
}

/** One approval round: what it added, what isn't known yet, and its own recovery actions. */
export function RoundOutcome({ batch, run, runs, busy, command, targetUrl, writesTo }: Props) {
  // Only a queued request: once the runner has claimed it, a cancellation is not known to stop it.
  const cancellable =
    ['queued', 'running', 'stopping'].includes(run.state) ||
    (activeRequest(run) && run.dispatch_state === 'queued')
  // A cancelled check stops before its journal is settled; what it left unknown still applies.
  const warned =
    run.state === 'recovery_required' ||
    (run.state === 'stopping' && run.dispatch_state === 'queued' && uncertain(run) > 0)
  const unstarted = neverStarted(run)
  const effects = run.supported_effects ?? []
  const others = runs.filter(({ run_id: id }) => id !== run.run_id)
  const named = [run, ...others].flatMap((item) => item.supported_effects ?? [])
  const held = heldRecords(run, batch, named)

  function neededName(effect: SupportedEffectResultDto) {
    const needed = neededPart(effect, effects)
    return needed && written(needed, named, batch)
  }

  return (
    <Panel id={`run-${run.run_id}`} aria-label={`Round ${run.round_number}`}>
      <Heading>
        Round {run.round_number} · {roundStatus(run)}
      </Heading>
      {warned && <Banner tone="warn">{recoveryNote(run)}</Banner>}
      {unstarted && (
        <>
          <Paragraph>Approved. Nothing has been sent to InvenTree yet.</Paragraph>
          <Button disabled={busy} onClick={() => command(run, 'start')}>
            Queue supervised apply
          </Button>
        </>
      )}
      {run.dispatch_state === 'queued' && (run.state === 'queued' || activeRequest(run)) && (
        <Paragraph role="status">
          Waiting for the supervised runner. Closing this page does not cancel the request.
        </Paragraph>
      )}
      {run.dispatch_waiting && (
        <Banner tone="warn">
          {WAITING[run.dispatch_waiting](activeRequest(run) ? 'request' : 'round', writesTo)}
        </Banner>
      )}
      {run.part_outputs?.map((output) => (
        <Row key={output.operation_key}>
          <strong>{output.label}</strong>
          <Paragraph>
            {partStatus(run, output, targetUrl, held.get(output.operation_key))}
          </Paragraph>
          {!output.usable && !output.deleted && output.remote_pks.length > 0 && (
            <Small>Matched records: {output.remote_pks.join(', ')}</Small>
          )}
        </Row>
      ))}
      {run.part_attachments && <PartAttachments attachments={run.part_attachments} />}
      {effects.map((effect) => (
        <EffectOutcome
          key={effect.operation_key}
          effect={effect}
          title={effectTitle(effect, named, batch)}
          heldBack={heldBack(effect, effects, batch, named)}
          waitingFor={held.get(effect.operation_key)}
          partNeverMade={partNeverMade(effect, effects)}
          stockNeverAdded={stockNeverAdded(effect, effects)}
          followsCatalogue={CATALOGUE_PLANS.has(run.capability)}
          sending={run.dispatch_state === 'running'}
          part={partOf(effect, batch, targetUrl)}
          neededPart={neededName(effect)}
          busy={busy}
          unstarted={unstarted}
          fix={fixPlace(batch, effect)}
          recover={() =>
            command(run, 'recover', {
              kind: effect.recovery_action === 'verify_effect' ? 'assessment' : 'effect',
              keys: [effect.operation_key],
            })
          }
        />
      ))}
      {run.operations.map((operation) => (
        <Row key={operation.operation_key}>
          <strong>
            {operation.lot_label} · {operation.quantity}
          </strong>
          <Paragraph>
            {operation.certainty === 'confirmed' && operation.remote_pk ? (
              <>
                <TargetLink base={targetUrl} path={`web/stock/item/${operation.remote_pk}/`}>
                  {`Stock item ${operation.remote_pk}`}
                </TargetLink>{' '}
                added
              </>
            ) : refusedStock(run, operation.operation_key) ? (
              'InvenTree refused this stock item, so it was not created.'
            ) : operation.certainty === 'unknown' ? (
              uncertainStock(run, operation, writesTo)
            ) : (
              notAdded(run, operation, held.get(operation.operation_key))
            )}
          </Paragraph>
          {operation.certainty === 'unknown' && operation.remote_pk && (
            <Small>
              Matched stock item {operation.remote_pk}; its full result is not confirmed yet.
            </Small>
          )}
          {operation.recovery_allowed && (
            <Button
              disabled={busy}
              onClick={() =>
                command(run, 'recover', { kind: 'stock', keys: [operation.operation_key] })
              }
            >
              Resume original operation: {operation.lot_label}
            </Button>
          )}
        </Row>
      ))}
      {run.attachments?.map((attachment) => (
        <AttachmentOutcome
          key={attachment.artifact_key}
          attachment={attachment}
          busy={busy}
          recover={() =>
            command(run, 'recover', { kind: 'attachment', keys: [attachment.artifact_key] })
          }
        />
      ))}
      {cancellable && (
        <Field>
          <Small>Cancelling stops further requests; it cannot undo one already sent.</Small>
          <Button
            disabled={busy || run.state === 'stopping'}
            onClick={() => command(run, 'cancel')}
          >
            Request cancellation
          </Button>
        </Field>
      )}
      {run.cancellation_requested && <Small>Cancellation was requested.</Small>}
      <DebugDetails
        label="Round details"
        rows={[
          { label: 'Run', value: run.run_id },
          { label: 'Approval', value: run.approval_id },
          { label: 'State', value: run.state },
          { label: 'Effect certainty', value: run.effect_certainty },
          { label: 'Revision', value: run.revision },
        ]}
      />
    </Panel>
  )
}

const Row = styled.div`
  padding: ${space[6]} 0;
  border-top: 1px solid ${color.line};
`
