import styled from 'styled-components'
import type { RoundOrderDto } from '@invimport/contracts'
import { orderName, orderOpen, orderPath, ORDER_STATUS_LABELS } from '#/changes/orders'
import { EventTime, Paragraph, Small, TargetLink } from '#/components/ui'
import { color, space } from '#/theme/generated/tokens'

type Props = {
  order: RoundOrderDto
  /** The round sends nothing more, so what it left open stays open. */
  roundOver: boolean
  targetUrl: string | null
}

/** The order a round makes or adds to, as InvenTree had it when the round last read it. */
export function RoundOrder({ order, roundOver, targetUrl }: Props) {
  const { pk, last_read: read } = order
  if (!pk) {
    return null
  }
  const link = (
    <TargetLink base={targetUrl} path={orderPath(pk)}>
      {orderName(order)}
    </TargetLink>
  )
  return (
    <Row>
      <strong>Purchase order {link}</strong>
      {read && (
        <Paragraph>
          {ORDER_STATUS_LABELS[read.status]} when last read, <EventTime at={read.read_at} />
        </Paragraph>
      )}
      {roundOver && orderOpen(order) && (
        <Small>This round didn’t finish the order, so it is still open in InvenTree.</Small>
      )}
    </Row>
  )
}

const Row = styled.div`
  padding: ${space[6]} 0;
  border-top: 1px solid ${color.line};
`
