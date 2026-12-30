import { useId, type ReactNode } from 'react'
import styled from 'styled-components'
import type { ManualOrderLotDto, ManualOrderPlanDto } from '@invimport/contracts'
import { orderPath } from '#/changes/orders'
import { Heading, KeyValue, Small, TargetLink } from '#/components/ui'
import { CheckboxLabel, HeldCheckbox } from '#/forms'
import { useTargetNavigation } from '#/header/useTargetNavigation'
import { color, space } from '#/theme/generated/tokens'

type Props = {
  plan: ManualOrderPlanDto
  lotLabel: (id: string) => string
  disabled: boolean
  /** Prepares the same lots again, with or without completing the order after them. */
  onFinishes: (finishes: boolean) => void
}

/** What a round does with one lot's stock, and why the lot has no line when it has none. */
function lotText({ added, line, no_line_because: because }: ManualOrderLotDto) {
  if (added === 'off_order') {
    return 'Added as usual, and not on the order'
  }
  if (added === 'received') {
    return 'Received on its line'
  }
  if (line) {
    return 'Linked to the order. Its line stays unreceived.'
  }
  return because === 'order_complete'
    ? 'Linked with no line, because the order is already complete'
    : 'Linked with no line, because it has no supplier part number'
}

const row = (label: string, value: string, content?: ReactNode) =>
  ({ label, value, content, state: 'plain' }) as const

/** The order the approval makes or adds to: what it is sent, each lot's part in it, and its end. */
export function PlannedOrder({ plan, lotLabel, disabled, onFinishes }: Props) {
  const base = useTargetNavigation()
  const outstandingId = useId()
  const { existing, finishes } = plan
  const none = plan.lots.every(({ added }) => added === 'off_order')
  const closesItself = plan.warnings.some(({ code }) => code === 'order_closes_early')
  // A lot's row already says why it has no line.
  const warnings = plan.warnings.filter(({ code }) => code !== 'order_lot_without_line')

  const about = (lotId: string | null) => warnings.filter((warning) => warning.lot_id === lotId)

  const sent = existing
    ? []
    : [
        row('Order number', plan.number ?? 'None'),
        row('Purchase date', plan.purchase_date ?? 'The day it is made'),
        row('Description', plan.description),
        ...(plan.currency ? [row('Currency', plan.currency)] : []),
        ...(plan.note ? [row('Notes', plan.note)] : []),
      ]

  return (
    <Block aria-label="Purchase order">
      <Heading as="h3">Purchase order</Heading>
      {none ? (
        <Small>None of these lots goes on the batch’s order, so nothing is sent for it.</Small>
      ) : (
        <KeyValue
          rows={[
            row(
              'Order',
              existing?.label ?? 'New',
              existing && (
                <TargetLink base={base} path={orderPath(existing.pk)}>
                  {existing.label}
                </TargetLink>
              ),
            ),
            row('Supplier', plan.supplier_label),
            ...sent,
          ]}
        />
      )}
      {about(null).map(({ code, message }) => (
        <Small key={`${code}:${message}`}>{message}</Small>
      ))}
      <Lots>
        {plan.lots.map((lot) => (
          <li key={lot.lot_id}>
            <strong>{lotLabel(lot.lot_id)}</strong>
            <Small>{lotText(lot)}</Small>
            {about(lot.lot_id).map(({ code, message }) => (
              <Small key={code}>{message}</Small>
            ))}
          </li>
        ))}
      </Lots>
      {finishes.offered && (
        <CheckboxLabel>
          <HeldCheckbox checked={finishes.chosen} held={disabled} onChange={onFinishes} />
          This finishes the order
        </CheckboxLabel>
      )}
      {finishes.offered && !closesItself && (
        <Small>
          {finishes.chosen
            ? 'InvenTree completes the order once every lot is received, and it takes no more lines.'
            : 'The order stays open for more lots.'}
        </Small>
      )}
      {!none && finishes.outstanding.length > 0 && (
        <div>
          <Small id={outstandingId}>
            The order stays open, because these lines on it aren’t received:
          </Small>
          <Outstanding aria-labelledby={outstandingId}>
            {finishes.outstanding.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </Outstanding>
        </div>
      )}
    </Block>
  )
}

const Block = styled.section`
  display: grid;
  gap: ${space[4]};
  margin-top: ${space[6]};
  padding-top: ${space[6]};
  border-top: 1px solid ${color.line};
`
const Lots = styled.ul`
  display: grid;
  gap: ${space[4]};
  margin: 0;
  padding: 0;
  list-style: none;
  li {
    display: grid;
    gap: ${space[1]};
    overflow-wrap: anywhere;
  }
`
const Outstanding = styled.ul`
  margin: ${space[2]} 0 0;
  padding-left: ${space[6]};
`
