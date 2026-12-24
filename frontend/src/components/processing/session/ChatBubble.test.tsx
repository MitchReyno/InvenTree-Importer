import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { at } from '#/test/session-history'
import { ChatBubble } from './ChatBubble'

type Props = Parameters<typeof ChatBubble>[0]

const show = (props: Partial<Props> = {}) =>
  render(<ChatBubble mine author="You" text="Use the reel" {...props} />).container
    .firstElementChild as HTMLElement

test('a message being sent says so, and nothing can link to it yet', () => {
  const bubble = show()
  expect(bubble).toHaveTextContent(/^You.*Use the reel.*Sending…$/)
  expect(bubble).not.toHaveAttribute('tabindex')
  expect(show({ pendingLabel: 'Saved' })).toHaveTextContent(/Saved$/)
})

test('a saved message shows its time and can be brought into view', () => {
  const bubble = show({ id: 'entry-1', at: at(3), mine: false, author: 'Research' })
  expect(bubble.querySelector('time')).toHaveAttribute('datetime', at(3))
  expect(bubble).not.toHaveTextContent('Sending…')
  expect(bubble).toHaveAttribute('id', 'entry-1')
  expect(bubble).toHaveAttribute('tabindex', '-1')
  expect(bubble).toHaveAttribute('data-mine', 'false')
})

test('an answer quotes its question, with what it changed and where it leads', () => {
  const bubble = show({
    quote: { asker: 'Research', question: 'Which variant?' },
    note: 'Sets the Part',
    delivery: 'Read',
    links: <a href="#lot">Open lot</a>,
  })
  expect(bubble).toHaveTextContent('Research asked')
  expect(bubble).toHaveTextContent('Which variant?')
  expect(bubble).toHaveTextContent('Sets the Part')
  expect(bubble).toHaveTextContent('Read')
  expect(screen.getByRole('link', { name: 'Open lot' })).toBeVisible()
  expect(show()).not.toHaveTextContent('asked')
})
