import styled from 'styled-components'
import { color, space } from '#/theme/generated/tokens'
import type { SupportedEffectResultDto } from '@invimport/contracts'
import { Link, Paragraph, Small, Button } from '#/components/ui'

type Conflict = NonNullable<SupportedEffectResultDto['conflict']>

/**
 * Why an effect was not written: a Part field's re-read found it no longer empty, or a stock
 * line's intake barcode belonged to another item.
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
  attribution_conflict:
    'the stock item or its intake barcode belonged to another barcode or item in InvenTree',
}

const ACTIONS: Record<NonNullable<SupportedEffectResultDto['recovery_action']>, string> = {
  verify_effect: 'Inspect known original effect',
  resume_effect: 'Resume selected original effect',
  resend_link: 'Link the intake barcode again',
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
  const record =
    effect.kind === 'create_location'
      ? 'location'
      : effect.kind === 'create_company'
        ? 'supplier'
        : null
  let status = 'No effect confirmed'
  if (planned) {
    status = 'Planned effect · not queued'
  } else if (effect.certainty === 'confirmed') {
    status = record
      ? `Created new ${record} #${effect.remote_pks[0]}`
      : 'Historical effect confirmed'
  } else if (effect.conflict) {
    const owner = effect.key_owner ? ` (stock item #${effect.key_owner})` : ''
    status = `Not written: ${CONFLICTS[effect.conflict]}${owner}. Nothing was changed, and it isn’t sent again.`
  } else if (effect.attribution_unreadable) {
    status =
      'InvenTree’s answer did not show whether this line’s intake barcode is free, so no stock was created.'
  } else if (effect.manual_inspection) {
    const part = effect.stock_item
      ? `stock item #${effect.stock_item}`
      : effect.inputs.part
        ? `Part ${effect.inputs.part}`
        : 'the Part'
    status = `It isn’t known whether this was written, and nothing here can check it. Look at ${part} in InvenTree. It is never sent again.`
  } else if (effect.rejected) {
    status =
      'InvenTree refused this value, so nothing was created. The round stays open, so a corrected value cannot be sent yet.'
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
