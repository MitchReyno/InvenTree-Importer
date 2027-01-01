import type { ReactNode } from 'react'
import styled from 'styled-components'
import { color, space } from '#/theme/generated/tokens'
import type { EffectAnswerDto, SupportedEffectResultDto } from '@invimport/contracts'
import { FULL_DATASHEET_COMMENT } from '@invimport/contracts/media'
import { namedList, waitingText } from '#/changes/catalogue-holds'
import {
  catalogueNoun,
  neverSentBecause,
  refusalText,
  type NeededPart,
} from '#/changes/catalogue-results'
import {
  changeConflict,
  changeMade,
  changeUnknown,
  isMakerFile,
  isPartChange,
} from '#/changes/existing-part-results'
import type { LostRecord } from '#/changes/lost-records'
import { receiptUnknown } from '#/changes/receipts'
import { PROMISES } from '#/changes/promises'
import { stopsAgain } from '#/changes/round-words'
import { CommandButton } from './CommandButton'
import { FixLink, type Fix } from './FixLink'
import { NEVER_AGAIN, goneEnding, isOrderStep, neverSentLead, sentAgain } from '#/changes/way-on'
import { EventTime, Link, Paragraph, Small } from '#/components/ui'
import { EffectAnswers } from './EffectAnswers'

type Conflict = NonNullable<SupportedEffectResultDto['conflict']>
/** The conflicts that are the operator's own answer. */
type OperatorAnswer = 'create_not_made' | 'record_kept_as_found'

/**
 * Why an effect was not written: a Part field's re-read found it no longer empty, a stock line's
 * intake barcode belonged to another item, a link was settled without the barcode, a stock item
 * held other tags, the record it was written to, or made, was deleted before the write was
 * confirmed, or an item may be the one an earlier round made.
 */
const CONFLICTS: Record<Exclude<Conflict, OperatorAnswer>, string> = {
  image_present: 'the Part had an image in InvenTree before this run could set one',
  datasheet_present: 'the Part had a datasheet in InvenTree before this run could add one',
  parameter_present:
    'the Part had a value for this parameter in InvenTree before this run could add one',
  parameter_filled:
    'the parameter’s empty value was filled in InvenTree before this run could fill it',
  parameter_missing:
    'the empty parameter it was to fill is gone from InvenTree, or now has another template',
  attribution_key_taken:
    'another stock item already carried this line’s intake barcode, so no stock was created',
  attribution_conflict: 'another stock item carries this line’s intake barcode',
  attribution_key_unlinked:
    'this line’s intake barcode was already on the stock item it created, though this run never linked it',
  link_not_attributed: 'the stock item was kept without this line’s intake barcode',
  attachment_parent_missing: 'the record was deleted in InvenTree, and this upload is gone too',
  link_item_missing: 'the stock item was deleted in InvenTree before it could be linked',
  part_missing: 'the Part was deleted in InvenTree, with any change this run made to it',
  own_record_missing: 'the record it was written as was deleted in InvenTree',
  tags_conflict: 'the stock item already had tags',
  existing_value_changed: 'the parameter no longer held the value it was to replace',
  part_locked: 'the Part was locked in InvenTree, which refuses changes to its parameters',
  parameter_value_refused: 'InvenTree would now refuse this value, or keep it differently',
  manufacturer_part_present: 'the Part already had a manufacturer part from this company',
  supplier_part_present: 'the Part already had a supplier part from this company',
  company_role_missing:
    'the company was no longer a manufacturer or supplier in InvenTree, as this needs',
  part_not_purchaseable:
    'the Part was not purchaseable in InvenTree, which refuses manufacturer and supplier parts of it',
  earlier_stock_found:
    'InvenTree has a stock item that may be the one an earlier round made for this lot, after you said it made nothing',
  order_not_unique: 'InvenTree has more than one order with this batch’s tag',
  order_differs: 'the order has another supplier, number or date in InvenTree',
  order_status_changed: 'someone or something else moved the order in InvenTree',
  order_line_differs: 'the lot’s line on the order isn’t as this round planned it',
  order_line_received: 'something was already received on the lot’s order line',
  order_settings_changed:
    'an InvenTree setting changed, and would complete the order early or convert the price',
  part_virtual: 'InvenTree made the Part virtual, and receives no stock of one',
  order_left_as_is: 'InvenTree didn’t change the order, and you left it as it was',
}

/** Why a step of an order stopped. It may have been sent first, so none says nothing changed. */
const ORDER_CONFLICTS: ReadonlySet<Conflict> = new Set([
  'order_not_unique',
  'order_differs',
  'order_status_changed',
  'order_line_differs',
  'order_line_received',
  'order_settings_changed',
  'part_virtual',
  'order_left_as_is',
])

/** Why the conflict stopped the effect, naming the item InvenTree showed. */
function conflictReason(
  effect: SupportedEffectResultDto,
  conflict: Exclude<Conflict, OperatorAnswer>,
) {
  // The line's own item read back with another barcode, rather than our key on another item.
  const ownItemRelabelled =
    conflict === 'attribution_conflict' &&
    effect.key_owner !== undefined &&
    effect.key_owner === effect.stock_item
  if (ownItemRelabelled) {
    return `the stock item this line created (#${effect.key_owner}) already carries another barcode`
  }
  if (conflict === 'datasheet_present' && isMakerFile(effect)) {
    // A whole document follows the run's own pages, so what stopped it may have come after them.
    return effect.inputs.comment === FULL_DATASHEET_COMMENT
      ? `${inspectionTarget(effect)} had a datasheet in InvenTree that this run didn’t add`
      : `${inspectionTarget(effect)} had a datasheet in InvenTree before this run could add one`
  }
  if (conflict === 'order_status_changed' && effect.existing_record?.value) {
    return `the order is “${effect.existing_record.value}” in InvenTree`
  }
  const owner = effect.key_owner ? ` (stock item #${effect.key_owner})` : ''
  return `${changeConflict(effect) ?? CONFLICTS[conflict]}${owner}`
}

/** The record an inspection asks the operator to look at in InvenTree. */
function inspectionTarget(effect: SupportedEffectResultDto) {
  if (effect.stock_item) {
    return `stock item #${effect.stock_item}`
  }
  if (isOrderStep(effect)) {
    return 'the purchase order'
  }
  if (effect.inputs.part) {
    return `Part ${effect.inputs.part}`
  }
  if (isMakerFile(effect)) {
    const { manufacturer_part: pk } = effect.inputs
    return pk ? `manufacturer part #${pk}` : 'the manufacturer part'
  }
  // The run names the item of a photo, note or tags step only while its create is confirmed.
  if (['stock_attachment', 'stock_tags', 'stock_note'].includes(effect.kind)) {
    return 'its stock item'
  }
  return 'the Part'
}

/** What was found deleted after InvenTree confirmed an effect. */
function deletedSince(effect: SupportedEffectResultDto) {
  return effect.moved_to_part
    ? `what it made was moved to Part ${effect.moved_to_part}, which`
    : inspectionTarget(effect)
}

/** What an unsent effect needed that was deleted, or each record it could be, by its kind. */
const DELETED_TARGETS: Partial<Record<SupportedEffectResultDto['kind'], string>> = {
  supplier: 'the Part, or the manufacturer part it names,',
  create_stock: 'its Part, or a location it needs,',
  create_location: 'the location it was to go in',
  create_order: 'the supplier it names',
  create_order_line: 'the purchase order, or the supplier part it names,',
}

/** The same in a round that also follows a deleted category, template or company. */
const DELETED_CATALOGUE_TARGETS: typeof DELETED_TARGETS = {
  ...DELETED_TARGETS,
  supplier: 'the Part, the manufacturer part it names, or a company either names,',
  parameter: 'the Part, or the parameter template it names,',
  manufacturer: 'the Part, or the company it names,',
  create_part: 'its category, or another record it needs,',
  create_category: 'a category above it',
  create_category_link: 'the category or parameter template it joins, or a category above it,',
  parameter_change: 'the Part, or the parameter template it names,',
  add_manufacturer_part: 'the Part, or the company it names,',
  parameter_fill: 'the Part, or the parameter template it names,',
}

function deletedTarget(
  effect: SupportedEffectResultDto,
  { partNeverMade, followsCatalogue }: { partNeverMade: boolean; followsCatalogue: boolean },
) {
  if (partNeverMade) {
    return effect.kind === 'create_stock'
      ? 'its Part, a location it needs, or a record its Part needs,'
      : 'a record its Part needs'
  }
  if (effect.kind === 'add_supplier_part') {
    const { manufacturer_part: held, manufacturer_part_operation_key: added } = effect.inputs
    return held || added
      ? 'the Part, its manufacturer part, or a company either names,'
      : 'the Part, or the company it names,'
  }
  if (isMakerFile(effect) && effect.dependencies.length > 0) {
    return `${inspectionTarget(effect)}, or another record it needs,`
  }
  const targets = followsCatalogue ? DELETED_CATALOGUE_TARGETS : DELETED_TARGETS
  return targets[effect.kind] ?? inspectionTarget(effect)
}

/** The new record kind a create names, if it creates one the operator chose to add. */
function createdRecord(effect: SupportedEffectResultDto) {
  if (effect.kind === 'create_location') {
    return 'location'
  }
  if (effect.kind === 'create_company') {
    return 'supplier'
  }
  if (effect.kind === 'create_order') {
    return 'purchase order'
  }
  return catalogueNoun(effect)
}

const ACTIONS: Record<NonNullable<SupportedEffectResultDto['recovery_action']>, string> = {
  verify_effect: 'Inspect known original effect',
  resume_effect: 'Resume selected original effect',
  resend_link: 'Link the intake barcode again',
  settle_without_link: 'Keep the stock without its intake barcode',
  resend_tags: 'Set the tags again',
  resend_receive: 'Receive it once more',
  settle_not_received: 'Settle it as not received',
  resend_order_action: 'Send it once more',
  leave_order_as_is: 'Leave the order as it is',
}

const isAnswer = (conflict: Conflict): conflict is OperatorAnswer =>
  conflict === 'create_not_made' || conflict === 'record_kept_as_found'

/** What the operator's own answer settled. */
function answeredStatus(effect: SupportedEffectResultDto, answer: OperatorAnswer, ending: string) {
  return answer === 'create_not_made'
    ? `You said nothing was made.${ending} If InvenTree still finishes it later, this round won’t know of it.`
    : `You kept #${effect.remote_pks[0]} as it is. This round writes nothing more to it.`
}

/** What the operator is told about a conflict, and what to check for a link left unlinked. */
function conflictStatus(effect: SupportedEffectResultDto, conflict: Conflict, ending: string) {
  if (isAnswer(conflict)) {
    return answeredStatus(effect, conflict, ending)
  }
  if (conflict === 'link_not_attributed') {
    return `Not linked: ${inspectionTarget(effect)} was kept without this line’s intake barcode. A lost link may still put the barcode on it later, replacing any label added since, so check its barcode in InvenTree.`
  }
  // A write may have reached InvenTree before the record went, so "nothing was changed" is not said.
  if (conflict === 'link_item_missing') {
    return `Not linked: ${inspectionTarget(effect)} was deleted in InvenTree before this line’s intake barcode could be linked.${NEVER_AGAIN}`
  }
  if (conflict === 'attachment_parent_missing') {
    return `No longer in InvenTree: ${inspectionTarget(effect)} was deleted, and this upload is gone too.${goneEnding(effect)}`
  }
  if (conflict === 'part_missing') {
    return `No longer in InvenTree: ${inspectionTarget(effect)} was deleted, with any change this run made to it.${goneEnding(effect)}`
  }
  if (conflict === 'own_record_missing') {
    if (effect.kind === 'stock_tags') {
      return `No longer in InvenTree: ${inspectionTarget(effect)} was deleted, with any tags this run set on it. ${PROMISES.never_again('sent', 'They aren’t')}`
    }
    if (effect.remote_pks.length === 0) {
      return `No longer in InvenTree: ${inspectionTarget(effect)} was deleted, with anything this round added to it.${ending}`
    }
    return `No longer in InvenTree: record #${effect.remote_pks[0]}, which held this, was deleted.${goneEnding(effect)}`
  }
  if (conflict === 'earlier_stock_found') {
    const item = effect.existing_record ? ` It is stock item #${effect.existing_record.pk}.` : ''
    return `Not added: ${CONFLICTS[conflict]}.${item}`
  }
  // The item is attributed only once an update was sent, and one that was lost may still land.
  if (conflict === 'tags_conflict' && effect.remote_pks.length > 0) {
    return `Tags not confirmed: ${inspectionTarget(effect)} has tags other than the ones planned. ${PROMISES.never_again('sent', 'They aren’t')} A lost update may still replace the item’s tags later, so check them in InvenTree.`
  }
  if (ORDER_CONFLICTS.has(conflict)) {
    return `Stopped: ${conflictReason(effect, conflict)}.${ending}`
  }
  return `Not written: ${conflictReason(effect, conflict)}. Nothing was changed.${ending}`
}

const UPDATE_KINDS: ReadonlySet<SupportedEffectResultDto['kind']> = new Set([
  'link_stock_barcode',
  'parameter_change',
  'part_image',
  'stock_tags',
  'issue_order',
  'complete_order',
])

/**
 * Whether an effect changes a record InvenTree has, whose ID its request names (`writeTarget`). A
 * fill does only where the Part has an empty parameter.
 */
const isUpdate = ({ kind, remote_pks: pks }: SupportedEffectResultDto) =>
  UPDATE_KINDS.has(kind) || (kind === 'parameter_fill' && pks.length > 0)

/** What the latest check of an issue or completion found, by what can be done after it. */
const ACTION_CHECKED: Readonly<Record<string, string>> = {
  resend_order_action: 'InvenTree hasn’t changed the order. This can be sent once more.',
  leave_order_as_is: 'InvenTree didn’t change the order either time this was sent.',
}

/** What an effect whose result isn't known says, naming nothing to look for while it may be sent. */
function unknownStatus(
  effect: SupportedEffectResultDto,
  { lost, sending }: { lost?: LostRecord; sending: boolean },
) {
  if (effect.remote_pks.length > 1) {
    return 'InvenTree’s answer named more than one record, so nothing here can settle it. Look at them in InvenTree. This round never sends it again.'
  }
  const update = isUpdate(effect)
  if (sending) {
    // The run doesn't say whether its runner sends or only checks.
    return `InvenTree may be ${update ? 'saving' : 'adding'} this now, or it is being checked. Its result isn’t known yet.`
  }
  const receipt = receiptUnknown(effect)
  if (receipt) {
    return receipt
  }
  if (effect.kind === 'stock_tags') {
    return 'It isn’t known whether the tags were set. An inspection reads what the item has now, so tags you set yourself in InvenTree settle this too.'
  }
  if (effect.effect_answers?.lost && lost) {
    return `It isn’t known whether InvenTree kept this. Look there for ${lost.look}. This round never sends it again.`
  }
  if (isPartChange(effect)) {
    return changeUnknown(effect)
  }
  const record = createdRecord(effect)
  if (record) {
    return `The new ${record} may have been created; this round never creates it again`
  }
  if (effect.kind === 'issue_order' || effect.kind === 'complete_order') {
    return (
      ACTION_CHECKED[effect.recovery_action ?? ''] ??
      'It isn’t known whether InvenTree saved this. A check reads the order’s status.'
    )
  }
  if (effect.kind === 'link_stock_barcode') {
    // It can be linked again (`stepRecovery`).
    return 'It isn’t known whether InvenTree saved this.'
  }
  return update
    ? 'It isn’t known whether InvenTree saved this. This round never sends it again.'
    : 'It isn’t known whether InvenTree kept this. This round never sends it again.'
}

function confirmedStatus(effect: SupportedEffectResultDto, record: string | null) {
  if (effect.kind === 'create_order') {
    // The round may have found it made already, by its tag.
    return `InvenTree has this batch’s new purchase order as #${effect.remote_pks[0]}`
  }
  if (record) {
    return `Created new ${record} #${effect.remote_pks[0]}`
  }
  return isPartChange(effect) ? changeMade(effect) : 'Historical effect confirmed'
}

interface Props {
  effect: SupportedEffectResultDto
  /** The effect's heading, when it names the record; its label otherwise. */
  title?: string
  /** The records this one holds back while its result isn't known. */
  heldBack?: readonly string[]
  /** This round's records it waits for, which their latest inspection didn't find as created. */
  waitingFor?: readonly string[]
  /** Its Part's create was ruled out, so what is written to that Part never is. */
  partNeverMade?: boolean
  /** It is a step on a stock line that was ruled out, so it is never sent either. */
  stockNeverAdded?: boolean
  /** Its round also follows catalogue records, so one of those can be what was deleted. */
  followsCatalogue?: boolean
  /** The runner is at work, so a create without a result may just be the one being sent. */
  sending?: boolean
  /** The record a change or a file is on, linked when its place in InvenTree is known. */
  part?: { name: string; href?: string }
  /** What a supplier part, or a manufacturer part's file, needs from this round. */
  neededPart?: NeededPart
  /** The new record it needs whose own result isn't known. */
  awaited?: string
  busy: boolean
  recover: () => void
  unstarted?: boolean
  /** What to look for in InvenTree when nothing names the record this may have made. */
  lost?: LostRecord
  /** Sends the operator's answer for an effect nothing else can settle. */
  answer?: (answer: EffectAnswerDto) => void
  /** Names a location by its InvenTree ID, when the batch has read it. */
  locationName?: (pk: string) => string | undefined
  targetUrl?: string | null
  /** Where what stopped it is changed. */
  fix?: Fix
  /** What can be done about a step this round never made. */
  way?: ReactNode
  /** Its stock line, beside this row, says why it wasn't added. */
  hasLine?: boolean
  /** This round sends nothing more, and holds no lot for what it isn't sure of. */
  roundOver?: boolean
}

export function EffectOutcome({
  effect,
  title = effect.label,
  heldBack = [],
  waitingFor = [],
  partNeverMade = false,
  stockNeverAdded = false,
  followsCatalogue = false,
  sending = false,
  part,
  neededPart,
  awaited,
  busy,
  recover,
  unstarted = false,
  lost,
  answer,
  locationName,
  targetUrl = null,
  fix,
  way,
  hasLine = false,
  roundOver = true,
}: Props) {
  const planned =
    unstarted &&
    effect.certainty === 'none' &&
    effect.remote_pks.length === 0 &&
    effect.verification === null &&
    effect.recovery_action !== 'verify_effect'
  const record = createdRecord(effect)
  const ending = sentAgain(effect, roundOver)
  const notSent = neverSentLead(effect, roundOver)
  let status = 'No effect confirmed'
  if (planned) {
    status = 'Planned effect · not queued'
  } else if (effect.parent_deleted) {
    status = `InvenTree confirmed this when it was sent, but ${deletedSince(effect)} has since been found deleted. What was written may have gone too, or be left on nothing in InvenTree.`
  } else if (effect.certainty === 'confirmed') {
    status = confirmedStatus(effect, record)
  } else if (hasLine && (effect.rejected || stopsAgain(effect))) {
    status = 'Not added by this round.'
  } else if (effect.conflict) {
    status = conflictStatus(effect, effect.conflict, ending)
  } else if (effect.target_deleted) {
    status = `${notSent}: ${deletedTarget(effect, { partNeverMade, followsCatalogue })} was deleted in InvenTree.`
  } else if (stockNeverAdded) {
    status = `${notSent}: its stock item can’t be added.`
  } else if (effect.not_sent_because) {
    status = `${notSent}: ${neverSentBecause(effect, neededPart)}`
  } else if (waitingFor.length > 0) {
    status = waitingText(waitingFor, 'Not sent')
  } else if (awaited) {
    status = `Not sent: it waits until it is known whether the ${awaited} was added.`
  } else if (effect.attribution_unreadable) {
    status =
      'InvenTree’s answer did not show whether this line’s intake barcode is free, so no stock was created.'
  } else if (effect.rejected) {
    status = refusalText(effect, ending)
  } else if (effect.certainty === 'unknown') {
    status = unknownStatus(effect, { lost, sending })
  }
  // The check's own words, the operator's answer to it, or a refusal say what became of the effect.
  const shown =
    effect.effect_answers?.check || effect.conflict === 'record_kept_as_found' || effect.rejected
  return (
    <EffectRow>
      <strong>{title}</strong>
      <Paragraph>
        {status}
        {way}
      </Paragraph>
      {part && (
        <Small>On {part.href ? <Link href={part.href}>{part.name}</Link> : part.name}</Small>
      )}
      {effect.effect_answered_at && (
        <Small>
          Answered <EventTime at={effect.effect_answered_at} />
        </Small>
      )}
      {!sending && heldBack.length > 0 && (
        <Small>Not sent, because they need it: {namedList(heldBack)}.</Small>
      )}
      {effect.remote_pks.length > 0 && !effect.rejected && (
        <Small>Attributed IDs: {effect.remote_pks.join(', ')}</Small>
      )}
      {/* TODO(#1501): an item deleted in InvenTree since still shows its last inspection. */}
      {effect.verification && !shown && (
        <Small>Latest inspection: {effect.verification.replaceAll('_', ' ')}</Small>
      )}
      {/* A conflict is never offered again. */}
      {!planned && effect.recovery_action && !effect.conflict && (
        <CommandButton disabled={busy} onClick={recover}>
          {ACTIONS[effect.recovery_action]}: {title}
        </CommandButton>
      )}
      {effect.effect_answers && answer && (
        <EffectAnswers
          title={title}
          kind={effect.kind}
          answers={effect.effect_answers}
          lost={lost}
          locationName={locationName}
          targetUrl={targetUrl}
          busy={busy}
          answer={answer}
        />
      )}
      <FixLink fix={fix} />
    </EffectRow>
  )
}

/** One effect as a divided row on the round's surface, not a nested box. */
const EffectRow = styled.div`
  display: grid;
  gap: ${space[3]};
  justify-items: start;
  padding: ${space[5]} 0;
  border-top: 1px solid ${color.line};
`
