import styled from 'styled-components'
import { color, space } from '#/theme/generated/tokens'
import type { SupportedEffectResultDto } from '@invimport/contracts'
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
  return `${CONFLICTS[conflict]}${owner}`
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

/** What an unsent effect needed that was deleted; one of two for an effect that needs both. */
function deletedTarget(effect: SupportedEffectResultDto) {
  if (effect.kind === 'supplier') {
    return 'the Part, or the manufacturer part it names,'
  }
  if (effect.kind === 'create_stock') {
    return 'its Part, or a location it needs,'
  }
  if (effect.kind === 'create_location') {
    return 'the location it was to go in'
  }
  return inspectionTarget(effect)
}

/** The new record kind a create names, if it creates one the operator chose to add. */
function createdRecord(effect: SupportedEffectResultDto) {
  if (effect.kind === 'create_location') {
    return 'location'
  }
  if (effect.kind === 'create_company') {
    return 'supplier'
  }
  return null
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

interface Props {
  effect: SupportedEffectResultDto
  busy: boolean
  recover: () => void
  unstarted?: boolean
  /** Where a refused value is set, and that place's name. */
  fix?: { place: 'Review' | 'Capture'; href: string }
}

export function EffectOutcome({ effect, busy, recover, unstarted = false, fix }: Props) {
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
    status = record
      ? `Created new ${record} #${effect.remote_pks[0]}`
      : 'Historical effect confirmed'
  } else if (effect.conflict) {
    status = conflictStatus(effect, effect.conflict)
  } else if (effect.target_deleted) {
    status = `Not sent, and never will be: ${deletedTarget(effect)} was deleted in InvenTree.`
  } else if (effect.attribution_unreadable) {
    status =
      'InvenTree’s answer did not show whether this line’s intake barcode is free, so no stock was created.'
  } else if (effect.manual_inspection) {
    status = `It isn’t known whether this was written, and nothing here can check it. Look at ${inspectionTarget(effect)} in InvenTree. It is never sent again.`
  } else if (effect.rejected) {
    status =
      'InvenTree refused this value, so nothing was created. The round stays open, so a corrected value cannot be sent yet.'
  } else if (effect.certainty === 'unknown' && effect.kind === 'stock_tags') {
    status =
      'It isn’t known whether the tags were set. An inspection reads what the item has now, so tags you set yourself in InvenTree settle this too.'
  } else if (effect.certainty === 'unknown') {
    status = record
      ? `The new ${record} may have been created; it is never created again for this draft`
      : 'Effect is unknown; no create retry is allowed'
  }
  return (
    <EffectRow>
      <strong>{effect.label}</strong>
      <Paragraph>{status}</Paragraph>
      {effect.remote_pks.length > 0 && (
        <Small>Attributed IDs: {effect.remote_pks.join(', ')}</Small>
      )}
      {effect.verification && (
        <Small>Latest inspection: {effect.verification.replaceAll('_', ' ')}</Small>
      )}
      {/* A conflict or an effect only InvenTree can settle is never offered again. */}
      {!planned && effect.recovery_action && !effect.conflict && !effect.manual_inspection && (
        <Button disabled={busy} onClick={recover}>
          {ACTIONS[effect.recovery_action]}: {effect.label}
        </Button>
      )}
      {fix && (
        <Link href={fix.href}>
          See in {fix.place}: {effect.label}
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
