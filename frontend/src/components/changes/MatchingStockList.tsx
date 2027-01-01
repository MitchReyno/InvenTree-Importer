import styled from 'styled-components'
import type { MatchingStockDto } from '@invimport/contracts'
import { Link, Small } from '#/components/ui'
import { color, space } from '#/theme/generated/tokens'
import { CommandButton } from './CommandButton'

interface Props {
  items: readonly MatchingStockDto[]
  locationName?: (pk: string) => string | undefined
  targetUrl: string | null
  busy: boolean
  use: (pk: string) => void
}

/** Stock equal to what was sent, with enough about each item to tell whether this round made it. */
export function MatchingStockList({ items, locationName, targetUrl, busy, use }: Props) {
  function placed(pk: string | null) {
    if (!pk) {
      return 'in no location'
    }
    const name = locationName?.(pk)
    return name ? `in ${name} (#${pk})` : `in location #${pk}`
  }

  return (
    <List aria-label="Stock that may be this item">
      {items.map((item) => (
        <li key={item.pk}>
          {targetUrl ? (
            <Link href={`${targetUrl}web/stock/item/${item.pk}/`}>Stock item #{item.pk}</Link>
          ) : (
            <strong>Stock item #{item.pk}</strong>
          )}
          <Small>
            {item.quantity} {placed(item.location_pk)} ·{' '}
            {item.batch ? `batch ${item.batch}` : 'no batch'} · created {item.inventree_created}{' '}
            (InvenTree’s own time)
          </Small>
          <CommandButton size="sm" disabled={busy} onClick={() => use(item.pk)}>
            Use stock item #{item.pk}
          </CommandButton>
        </li>
      ))}
    </List>
  )
}

const List = styled.ul`
  display: grid;
  margin: 0;
  padding: 0;
  list-style: none;
  li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: ${space[4]};
    padding: ${space[4]} 0;
    border-top: 1px solid ${color.line};
  }
`
