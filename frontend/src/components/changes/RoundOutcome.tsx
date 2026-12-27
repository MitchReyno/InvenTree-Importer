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
import { onlyKept, recoverable, supportedInventreeText } from '@invimport/contracts'
import type {
  CaptureSnapshotDto,
  ManualRunDto,
  PartOutputDto,
  SupportedEffectResultDto,
} from '@invimport/contracts'
import {
  awaitedRecord,
  effectTitle,
  heldBack,
  neverSentBecause,
  partNeverMade,
  stockNeverAdded,
  written,
} from '#/changes/catalogue-results'
import { changedPart, isMakerFile, isPartChange, neededPart } from '#/changes/existing-part-results'
import { heldRecords, waitingText } from '#/changes/catalogue-holds'
import { lostRecord, stockSought } from '#/changes/lost-records'
import { refusedFields, whyNotMade } from '#/changes/round-words'
import { wayOnNow, type WayOn } from '#/changes/way-on'
import { approvalDestination, type ApprovalTarget } from '#/header/approval-target'
import type { RunRecoverySelection } from '#/manual/types'
import { batchHref } from '#/navigation/batch-route'
import { draftHref } from '#/records/catalogue-drafts'
import { color, space } from '#/theme/generated/tokens'
import { AttachmentOutcome } from './AttachmentOutcome'
import { EffectOutcome } from './EffectOutcome'
import { PartAttachments } from './PartAttachments'
import { WayOnText } from './WayOnText'
import { fileRecord, sentFile, type FileNames } from '#/changes/file-effects'

interface Props {
  batch: CaptureSnapshotDto
  run: ManualRunDto
  /** Every round of the batch, since one can use what another made. */
  runs: readonly ManualRunDto[]
  /** The batch's lots that a round added or still has. */
  claimed: ReadonlySet<string>
  /** The batch's files by version, which name what the round sent. */
  files: FileNames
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
 * linked only after the create), so the operator is told what to look for, unless the runner may
 * still be sending it.
 */
function lostCreate(run: ManualRunDto, operation: StockLine, writesTo: ApprovalTarget | undefined) {
  const destination = approvalDestination(writesTo)
  if (run.dispatch_state === 'running') {
    return `${operation.lot_label} may be being added to ${destination} now. Its result isn’t known yet.`
  }
  return `It isn’t known whether ${operation.lot_label} was added to ${destination}. Look there for ${stockSought(operation)}. This round never creates it again.`
}

/** What a stock line whose create may have landed says. */
function uncertainStock(run: ManualRunDto, operation: StockLine, writesTo?: ApprovalTarget) {
  if (checksByImportReference(run)) {
    return `${operation.lot_label}’s result isn’t known yet; it is checked by its import reference. This round never creates it again.`
  }
  if (operation.remote_pk) {
    return `${operation.lot_label}’s result isn’t known yet. This round never creates it again.`
  }
  return lostCreate(run, operation, writesTo)
}

/** Where InvenTree has an item whose lot gives no location: it uses the Part's default one. */
function placedText(pk: string, locationName: (pk: string) => string | undefined) {
  const name = locationName(pk)
  return `The lot has no location. InvenTree has the item in ${name ? `${name} (#${pk})` : `location #${pk}`}.`
}

/** Why a round needs checking. */
const RECOVERY_NOTE =
  'InvenTree may have made a change this round hasn’t confirmed, or the original physical owner may still be active. Nothing is created again.'

type WaitReason = NonNullable<ManualRunDto['dispatch_waiting']>

/** What a queued dispatch starts: the round, or a request on a round that needs checking. */
type Starts = 'round' | 'request'

interface Waiting {
  starts: Starts
  writesTo?: ApprovalTarget
  capability: ManualRunDto['capability']
}

const WAITING: Record<WaitReason, (waiting: Waiting) => string> = {
  server_version_unsupported: ({ starts, writesTo, capability }) => {
    const destination = approvalDestination(writesTo)
    const supported = supportedInventreeText(capability ?? '')
    return `${destination} runs a version this ${starts} can’t be sent to, so nothing is sent. ${supported ? `It needs ${supported}. ` : ''}The runner keeps checking and starts the ${starts} once ${destination} runs a supported version.`
  },
  server_version_unreadable: ({ starts, writesTo }) => {
    const destination = approvalDestination(writesTo)
    return `The runner couldn’t confirm which version ${destination} runs, so nothing is sent. Possible causes: ${destination} isn’t answering, or its reply couldn’t be read. The runner keeps checking and starts the ${starts} once the check passes.`
  },
  writer_identity_changed: ({ starts, writesTo }) => {
    const writer = writesTo?.writer ?? 'the designated writer'
    return `The runner’s InvenTree token didn’t identify as ${writer}, so nothing is sent. The ${starts} starts once the runner is restarted with ${writer}’s token.`
  },
  writer_identity_unreadable: ({ starts, writesTo }) => {
    const destination = approvalDestination(writesTo)
    return `The runner couldn’t confirm with ${destination} whose token it holds, so nothing is sent. Possible causes: ${destination} isn’t answering, it refused the token, or its reply couldn’t be read. The runner keeps checking and starts the ${starts} once the check passes; a new token takes effect when the runner restarts.`
  },
}

const CHECKS: Record<WaitReason, string> = {
  server_version_unsupported: 'server version check',
  server_version_unreadable: 'server version check',
  writer_identity_changed: 'writer check',
  writer_identity_unreadable: 'writer check',
}

/** The check a wait is on, for the round's status line and the strip. */
export const waitingFor = (reason: WaitReason) => CHECKS[reason]

const STATES: Record<ManualRunDto['state'], string> = {
  queued: 'Approved, waiting to be queued',
  // True for a check too, which a result doesn't tell from a round being added.
  running: 'Working in InvenTree',
  stopping: 'Stopping',
  settled_complete: 'Added',
  settled_incomplete: 'Stopped before every record was added',
  recovery_required: 'Needs checking',
}

/** Whether a round stopped with nothing left to send, so what wasn't made never will be by it. */
const endedShort = (run: ManualRunDto) => run.state === 'settled_incomplete' && !recoverable(run)

function stateText(run: ManualRunDto) {
  if (onlyKept(run)) {
    return 'Finished; you kept what InvenTree had'
  }
  return endedShort(run) ? 'Some changes weren’t made' : STATES[run.state]
}

/** The same for a round that stopped, before what it added. */
function stoppedText(run: ManualRunDto) {
  if (onlyKept(run)) {
    return 'finished, and you kept what InvenTree had'
  }
  return endedShort(run) ? 'some changes weren’t made' : 'stopped'
}

/**
 * A request queued on a round that needs checking: a check, or a barcode resend or settle. Nothing
 * here says which. Once the runner takes it, the round is `running`.
 */
export const activeRequest = (run: ManualRunDto) =>
  run.state === 'recovery_required' && run.dispatch_state === 'queued'

/** The round's status line: a queued round says what it waits for, a revoked one that it stops. */
export function roundStatus(run: ManualRunDto) {
  if (run.dispatch_state !== 'queued') {
    return stateText(run)
  }
  if (run.state === 'stopping') {
    return 'Cancelling; nothing more is sent'
  }
  const queued = activeRequest(run) ? 'Request queued' : 'Queued'
  if (run.dispatch_waiting) {
    return `${queued}, waiting for the ${waitingFor(run.dispatch_waiting)}`
  }
  if (run.state === 'queued' || activeRequest(run)) {
    return `${queued} for the supervised runner`
  }
  return STATES[run.state]
}

export const activeRun = (run: ManualRunDto) =>
  activeRequest(run) ||
  (['queued', 'running', 'stopping'].includes(run.state) && run.dispatch_state !== 'not_requested')

/** Where each kind's value is set. An item's own files are never sent again without it. */
const SET_IN: Record<
  SupportedEffectResultDto['kind'],
  'draft' | 'part' | 'lot' | 'capture' | null
> = {
  create_category: 'draft',
  create_template: 'draft',
  create_category_link: 'draft',
  create_manufacturer: 'draft',
  create_part: 'part',
  parameter: 'part',
  manufacturer: 'part',
  supplier: 'part',
  parameter_fill: 'part',
  part_image: 'part',
  parameter_change: 'part',
  add_manufacturer_part: 'part',
  add_supplier_part: 'part',
  create_stock: 'lot',
  link_stock_barcode: 'lot',
  stock_tags: 'lot',
  create_location: 'capture',
  create_company: 'capture',
  part_attachment: 'part',
  datasheet_fill: 'part',
  manufacturer_datasheet: 'part',
  stock_attachment: null,
}

/** Values InvenTree refused as invalid; it stored nothing for them. */
export function refused(run: ManualRunDto) {
  return (run.supported_effects ?? []).filter((effect) => effect.rejected === true)
}

const effectOf = (run: ManualRunDto, key: string) =>
  run.supported_effects?.find((effect) => effect.operation_key === key)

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

/** Why a create that made nothing, or whose record was kept as it is, is over; null for another. */
function overBecause(effect: SupportedEffectResultDto | undefined) {
  if (effect?.conflict === 'create_not_made') {
    return 'Not created: you said nothing was made. This round never creates it again.'
  }
  if (effect?.conflict === 'record_kept_as_found') {
    return `You kept #${effect.remote_pks[0]} as it is, though it isn’t what this round sent. It is never created again.`
  }
  if (effect?.not_sent_because) {
    return `Not created, and this round never will: ${neverSentBecause(effect)}`
  }
  return null
}

/** What a stock line with no item says, given the changed records that hold it, if any. */
function notAdded(run: ManualRunDto, operation: StockLine, held: readonly string[] | undefined) {
  const effect = effectOf(run, operation.operation_key)
  if (effect?.rejected) {
    const fields = refusedFields(effect)
    return `InvenTree refused this stock item${fields && `’s ${fields}`}, so it was not created.`
  }
  if (effect?.conflict === 'own_record_missing') {
    return `Stock item ${operation.remote_pk} was deleted in InvenTree. It is never created again.`
  }
  if (effect?.target_deleted) {
    return stockRuledOut(run)
  }
  const over = overBecause(effect)
  if (over) {
    return over
  }
  if (effect?.conflict) {
    return `Not added: ${whyNotMade(effect)}.`
  }
  return held ? waitingText(held, 'Not added') : 'Not added yet.'
}

/** Results not known yet, counting each stock create once. */
function unknownResults(run: ManualRunDto) {
  return (
    run.operations.filter((value) => value.certainty === 'unknown').length +
    (run.supported_effects ?? []).filter(
      (value) => value.kind !== 'create_stock' && value.certainty === 'unknown',
    ).length +
    (run.attachments ?? []).filter((value) => value.certainty === 'unknown').length
  )
}

/** Results only a check can tell now: a running dispatch may still hear them. */
export function uncertain(run: ManualRunDto) {
  return run.dispatch_state === 'running' ? 0 : unknownResults(run)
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

export function roundSummary(run: ManualRunDto) {
  const added = run.confirmed_stock_ids.length
  if (run.state === 'running') {
    return 'working in InvenTree'
  }
  if (run.state === 'recovery_required' || run.effect_certainty === 'unknown') {
    return 'needs checking'
  }
  if (run.state === 'queued' && run.dispatch_state === 'not_requested') {
    return 'waiting to be queued'
  }
  if (run.state === 'settled_incomplete') {
    return `${stoppedText(run)}, ${added} stock ${added === 1 ? 'item' : 'items'} added`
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
    return 'Not created, and this round never will: its category, or another record it needs, was deleted in InvenTree.'
  }
  const over = overBecause(effectOf(run, output.operation_key))
  if (over) {
    return over
  }
  if (output.certainty === 'none' && held) {
    return waitingText(held, 'Not created')
  }
  if (output.certainty === 'none') {
    return neverStarted(run) ? 'Will be created once this round is queued' : 'Not created yet'
  }
  if (output.certainty === 'unknown') {
    return 'Its result isn’t known yet; this round never creates it again.'
  }
  // A confirmed Part that isn't usable failed its latest inspection (`recordUsable`).
  const inspection =
    output.verification === 'unavailable' ? 'couldn’t read it' : 'found it missing or changed'
  return `Part ${output.remote_pks[0]} was created, but its latest inspection ${inspection}. It is never created again.`
}

/** The record a change or a file is on, linked where that and InvenTree's address are known. */
function recordOf(
  effect: SupportedEffectResultDto,
  effects: readonly SupportedEffectResultDto[],
  batch: CaptureSnapshotDto,
  base: string | null,
) {
  const part = changedPart(effect, batch)
  if (part) {
    return { name: part.name, href: base ? `${base}web/part/${part.pk}/` : undefined }
  }
  const record = fileRecord(effect, effects, batch)
  return record && { name: record.name, href: base && record.path ? base + record.path : undefined }
}

/** Whether a change to an existing Part is over unsent, so what was confirmed can be looked at. */
const changeStopped = (effect: SupportedEffectResultDto) =>
  isPartChange(effect) && Boolean(effect.conflict || effect.not_sent_because)

/** A round that sends nothing more and holds no lot for a result it doesn't know. */
const roundOver = (run: ManualRunDto) =>
  run.state === 'settled_complete' || run.state === 'settled_incomplete'

/**
 * Where what a step was to write is set, when it was refused or can be changed there: its Part
 * record, draft or lot in Review, or a draft in Capture; nowhere for a catalogue draft retired
 * since, or for a step a later round took up.
 */
function fixPlace(batch: CaptureSnapshotDto, effect: SupportedEffectResultDto, way: WayOn | null) {
  const { rejected, kind, part_subject_id: id } = effect

  const review = (target: string) => ({ place: 'Review' as const, href: target })

  const settable = !way?.round && (rejected || changeStopped(effect) || way?.place)
  switch (settable ? SET_IN[kind] : null) {
    case 'draft': {
      const href = draftHref(batch, id)
      return href ? review(href) : undefined
    }
    case 'part':
      return review(
        batchHref(batch.id, { tab: 'review', view: 'records', recordType: 'part', recordId: id }),
      )
    case 'lot':
      return review(batchHref(batch.id, { tab: 'review', view: 'lots', lotId: id }))
    case 'capture':
      return { place: 'Capture' as const, href: batchHref(batch.id, { tab: 'capture' }) }
    case null:
      return undefined
  }
}

/** One approval round: what it added, what isn't known yet, and its own recovery actions. */
export function RoundOutcome({
  batch,
  run,
  runs,
  claimed,
  files,
  busy,
  command,
  targetUrl,
  writesTo,
}: Props) {
  // While a result is outstanding, a cancellation is not known to stop what the runner is doing.
  const cancellable =
    ['queued', 'stopping'].includes(run.state) ||
    (run.state === 'running' && unknownResults(run) === 0) ||
    activeRequest(run)
  // A cancelled check stops before its journal is settled; what it left unknown still applies.
  const warned =
    run.state === 'recovery_required' ||
    (run.state === 'stopping' && run.dispatch_state === 'queued' && uncertain(run) > 0)
  const unstarted = neverStarted(run)
  const effects = run.supported_effects ?? []
  const others = runs.filter(({ run_id: id }) => id !== run.run_id)
  const named = [run, ...others].flatMap((item) => item.supported_effects ?? [])
  const held = heldRecords(run, batch, named)

  const locationName = (pk: string) =>
    batch.observations.findLast((item) => item.model === 'location' && item.pk === pk)?.label

  function titleOf(effect: SupportedEffectResultDto) {
    const title = effectTitle(effect, named, batch)
    const file = sentFile(effect, files)
    return file ? `${title}: ${file}` : title
  }

  function neededBy(effect: SupportedEffectResultDto) {
    const needed = neededPart(effect, effects)
    const name = needed && written(needed, named, batch)
    const kept = needed?.conflict === 'record_kept_as_found'
    if (isMakerFile(effect)) {
      return needed && { name, pages: isMakerFile(needed), kept }
    }
    return name ? { name, kept } : undefined
  }

  const over = roundOver(run)

  const lines = new Set(run.operations.map((operation) => operation.operation_key))

  /** The way on for a line whose create made nothing; its step's own row only links to the lot. */
  function lineWay(operation: StockLine) {
    const effect = effectOf(run, operation.operation_key)
    return effect && operation.certainty === 'none'
      ? wayOnNow(effect, run, batch, claimed, over)
      : null
  }

  const steps = effects.map((effect) => {
    const way = wayOnNow(effect, run, batch, claimed, over)
    return { effect, way, fix: fixPlace(batch, effect, way) }
  })

  return (
    <Panel id={`run-${run.run_id}`} aria-label={`Round ${run.round_number}`}>
      <Heading>
        Round {run.round_number} · {roundStatus(run)}
      </Heading>
      {warned && <Banner tone="warn">{RECOVERY_NOTE}</Banner>}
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
          {WAITING[run.dispatch_waiting]({
            starts: activeRequest(run) ? 'request' : 'round',
            writesTo,
            capability: run.capability,
          })}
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
      {run.part_attachments && <PartAttachments attachments={run.part_attachments} files={files} />}
      {steps.map(({ effect, way, fix }) => (
        <EffectOutcome
          key={effect.operation_key}
          effect={effect}
          title={titleOf(effect)}
          heldBack={heldBack(effect, effects, batch, named)}
          waitingFor={held.get(effect.operation_key)}
          partNeverMade={partNeverMade(effect, effects)}
          stockNeverAdded={stockNeverAdded(effect, effects)}
          followsCatalogue={CATALOGUE_PLANS.has(run.capability)}
          sending={run.dispatch_state === 'running'}
          part={recordOf(effect, named, batch, targetUrl)}
          neededPart={neededBy(effect)}
          awaited={awaitedRecord(effect, effects, batch, named)}
          busy={busy}
          unstarted={unstarted}
          fix={fix}
          way={
            lines.has(effect.operation_key) ? undefined : <WayOnText batchId={batch.id} way={way} />
          }
          roundOver={over}
          recover={() =>
            command(run, 'recover', {
              kind: effect.recovery_action === 'verify_effect' ? 'assessment' : 'effect',
              keys: [effect.operation_key],
            })
          }
          lost={lostRecord(effect, run, batch, named) ?? undefined}
          answer={(answer) =>
            command(run, 'recover', { kind: 'answer', key: effect.operation_key, answer })
          }
          locationName={locationName}
          targetUrl={targetUrl}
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
            ) : operation.certainty === 'unknown' ? (
              uncertainStock(run, operation, writesTo)
            ) : (
              notAdded(run, operation, held.get(operation.operation_key))
            )}
            <WayOnText batchId={batch.id} way={lineWay(operation)} />
          </Paragraph>
          {operation.unplaced?.location_pk && (
            <Small>{placedText(operation.unplaced.location_pk, locationName)}</Small>
          )}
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
          file={files.get(attachment.version_id)}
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
