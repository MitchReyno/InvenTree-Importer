import styled from 'styled-components'
import { color, typeVar } from '#/theme/generated/tokens'

/** How far a message got. Each is said in words; the ticks only make it quick to scan. */
const MARKS = {
  sent: { ticks: '✓', words: 'Sent' },
  delivered: { ticks: '✓✓', words: 'Delivered · unread' },
  read: { ticks: '✓✓', words: 'Read' },
}

export function deliveryOf(entry: { read: boolean; delivered?: true }): keyof typeof MARKS {
  if (entry.read) {
    return 'read'
  }
  return entry.delivered ? 'delivered' : 'sent'
}

/** Whether the operator's message is saved, with the agent, or read by it. */
export function DeliveryMark({ state }: { state: keyof typeof MARKS }) {
  const { ticks, words } = MARKS[state]
  return (
    <Mark $read={state === 'read'}>
      <span aria-hidden="true">{ticks}</span> {words}
    </Mark>
  )
}

const Mark = styled.span<{ $read: boolean }>`
  white-space: nowrap;
  color: ${({ $read }) => ($read ? color.accent : 'inherit')};
  font-weight: ${({ $read }) => ($read ? typeVar.bodyStrong.weight : 'inherit')};
`
