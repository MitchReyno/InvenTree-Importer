import styled from 'styled-components'
import { color, space } from '#/theme/generated/tokens'
import type { SupportedEffectResultDto } from '@invimport/contracts'
import { namedList, waitingText } from '#/changes/catalogue-holds'
import { catalogueNoun, refusalText } from '#/changes/catalogue-results'
import { changeConflict, changeMade, isPartChange } from '#/changes/existing-part-results'
import { Link, Paragraph, Small, Button } from '#/components/ui'

type Conflict = NonNullable<SupportedEffectResultDto['conflict']>

/**
 * Why an effect was not written: a Part field's re-read found it no longer empty, a stock line's
 * intake barcode belonged to another item, a link was settled without the barcode, a stock item
 * held other tags, or the record it was written to, or made, was deleted before the write was
 * confirmed.
 */
const CONFLICTS: Record<Conflict, string> = {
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
}

/** Why the conflict stopped the effect, naming the item InvenTree showed. */
function conflictReason(effect: SupportedEffectResultDto, conflict: Conflict) {
  // The line's own item read back with another barcode, rather than our key on another item.
  const ownItemRelabelled =
    conflict === 'attribution_conflict' &&
    effect.key_owner !== undefined &&
    effect.key_owner === effect.stock_item
  if (ownItemRelabelled) {
    return `the stock item this line created (#${effect.key_owner}) already carries another barcode`
  }
  const owner = effect.key_owner ? ` (stock item #${effect.key_owner})` : ''
  return `${changeConflict(effect) ?? CONFLICTS[conflict]}${owner}`
}

/** The record an inspection asks the operator to look at in InvenTree. */
function inspectionTarget(effect: SupportedEffectResultDto) {
  if (effect.stock_item) {
    return `stock item #${effect.stock_item}`
  }
  if (effect.inputs.part) {
    return `Part ${effect.inputs.part}`
  }
  // The run names a photo's or tags step's item only while that item's create is confirmed.
  if (effect.kind === 'stock_attachment' || effect.kind === 'stock_tags') {
    return 'its stock item'
  }
  return 'the Part'
}

/** What an unsent effect needed that was deleted, or each record it could be, by its kind. */
const DELETED_TARGETS: Partial<Record<SupportedEffectResultDto['kind'], string>> = {
  supplier: 'the Part, or the manufacturer part it names,',
  create_stock: 'its Part, or a location it needs,',
  create_location: 'the location it was to go in',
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
  return catalogueNoun(effect)
}

const ACTIONS: Record<NonNullable<SupportedEffectResultDto['recovery_action']>, string> = {
  verify_effect: 'Inspect known original effect',
  resume_effect: 'Resume selected original effect',
  resend_link: 'Link the intake barcode again',
  settle_without_link: 'Keep the stock without its intake barcode',
  resend_tags: 'Set the tags again',
}

/** What the operator is told about a conflict, and what to check for a link left unlinked. */
function conflictStatus(effect: SupportedEffectResultDto, conflict: Conflict) {
  if (conflict === 'link_not_attributed') {
    return `Not linked: ${inspectionTarget(effect)} was kept without this line’s intake barcode. A lost link may still put the barcode on it later, replacing any label added since, so check its barcode in InvenTree.`
  }
  // A write may have reached InvenTree before the record went, so "nothing was changed" is not said.
  if (conflict === 'link_item_missing') {
    return `Not linked: ${inspectionTarget(effect)} was deleted in InvenTree before this line’s intake barcode could be linked. It isn’t sent again.`
  }
  if (conflict === 'attachment_parent_missing') {
    return `No longer in InvenTree: ${inspectionTarget(effect)} was deleted, and this upload is gone too. It isn’t sent again.`
  }
  if (conflict === 'part_missing') {
    return `No longer in InvenTree: ${inspectionTarget(effect)} was deleted, with any change this run made to it. It isn’t sent again.`
  }
  if (conflict === 'own_record_missing') {
    if (effect.kind === 'stock_tags') {
      return `No longer in InvenTree: ${inspectionTarget(effect)} was deleted, with any tags this run set on it. They aren’t sent again.`
    }
    return `No longer in InvenTree: record #${effect.remote_pks[0]}, which held this, was deleted. It isn’t sent again.`
  }
  // The item is attributed only once an update was sent, and one that was lost may still land.
  if (conflict === 'tags_conflict' && effect.remote_pks.length > 0) {
    return `Tags not confirmed: ${inspectionTarget(effect)} has tags other than the ones planned. They aren’t sent again, but a lost update may still replace the item’s tags later, so check them in InvenTree.`
  }
  return `Not written: ${conflictReason(effect, conflict)}. Nothing was changed, and it isn’t sent again.`
}

/** What an unsettled create of a new record says: with no PK, only InvenTree can show it. */
function uncertainRecord(effect: SupportedEffectResultDto, record: string, sending: boolean) {
  const look = !sending && catalogueNoun(effect) && effect.remote_pks.length === 0
  return `The new ${record} may have been created; it is never created again for this draft${look ? '. Look for it in InvenTree.' : ''}`
}

function confirmedStatus(effect: SupportedEffectResultDto, record: string | null) {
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
  /** The existing Part a change is on, linked when its place in InvenTree is known. */
  part?: { name: string; href?: string }
  /** The manufacturer part of this round that a supplier part is of. */
  neededPart?: string
  busy: boolean
  recover: () => void
  unstarted?: boolean
  /** Where a refused value is set, and that place's name. */
  fix?: { place: 'Review' | 'Capture'; href: string }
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
  busy,
  recover,
  unstarted = false,
  fix,
}: Props) {
  const planned =
    unstarted &&
    effect.certainty === 'none' &&
    effect.remote_pks.length === 0 &&
    effect.verification === null &&
    effect.recovery_action !== 'verify_effect'
  const record = createdRecord(effect)
  let status = 'No effect confirmed'
  if (planned) {
    status = 'Planned effect · not queued'
  } else if (effect.parent_deleted) {
    status = `InvenTree confirmed this when it was sent, but ${inspectionTarget(effect)} has since been found deleted. What was written may have gone too, or be left on nothing in InvenTree.`
  } else if (effect.certainty === 'confirmed') {
    status = confirmedStatus(effect, record)
  } else if (effect.conflict) {
    status = conflictStatus(effect, effect.conflict)
  } else if (effect.target_deleted) {
    status = `Not sent, and never will be: ${deletedTarget(effect, { partNeverMade, followsCatalogue })} was deleted in InvenTree.`
  } else if (effect.dependency_conflict) {
    status = `Not sent, and never will be: ${neededPart ? `the manufacturer part “${neededPart}” it is of` : 'a record it needs'} was not added.`
  } else if (stockNeverAdded) {
    status = 'Not sent, and never will be: its stock item can’t be added.'
  } else if (waitingFor.length > 0) {
    status = waitingText(waitingFor, 'Not sent')
  } else if (effect.attribution_unreadable) {
    status =
      'InvenTree’s answer did not show whether this line’s intake barcode is free, so no stock was created.'
  } else if (effect.manual_inspection) {
    status = `It isn’t known whether this was written, and nothing here can check it. Look at ${inspectionTarget(effect)} in InvenTree. It is never sent again.`
  } else if (effect.rejected) {
    status = refusalText(effect)
  } else if (effect.certainty === 'unknown' && effect.kind === 'stock_tags') {
    status =
      'It isn’t known whether the tags were set. An inspection reads what the item has now, so tags you set yourself in InvenTree settle this too.'
  } else if (effect.certainty === 'unknown') {
    status = record
      ? uncertainRecord(effect, record, sending)
      : 'Effect is unknown; no create retry is allowed'
  }
  return (
    <EffectRow>
      <strong>{title}</strong>
      <Paragraph>{status}</Paragraph>
      {part && (
        <Small>On {part.href ? <Link href={part.href}>{part.name}</Link> : part.name}</Small>
      )}
      {(!sending || effect.rejected) && heldBack.length > 0 && (
        <Small>Not sent, because they need it: {namedList(heldBack)}.</Small>
      )}
      {effect.remote_pks.length > 0 && (
        <Small>Attributed IDs: {effect.remote_pks.join(', ')}</Small>
      )}
      {effect.verification && (
        <Small>Latest inspection: {effect.verification.replaceAll('_', ' ')}</Small>
      )}
      {/* A conflict or an effect only InvenTree can settle is never offered again. */}
      {!planned && effect.recovery_action && !effect.conflict && !effect.manual_inspection && (
        <Button disabled={busy} onClick={recover}>
          {ACTIONS[effect.recovery_action]}: {title}
        </Button>
      )}
      {fix && (
        <Link href={fix.href}>
          See in {fix.place}: {title}
        </Link>
      )}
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
