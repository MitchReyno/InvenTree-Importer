import { render } from '@testing-library/react'
import { expect, test } from 'vitest'
import { DeliveryMark, deliveryOf } from './DeliveryMark'

test.each([
  [{ read: false }, '✓ Sent'],
  [{ read: false, delivered: true as const }, '✓✓ Delivered · unread'],
  [{ read: true }, '✓✓ Read'],
])('%o reads as “%s”', (entry, expected) => {
  const { container } = render(<DeliveryMark state={deliveryOf(entry)} />)

  expect(container.textContent).toBe(expected)
})
