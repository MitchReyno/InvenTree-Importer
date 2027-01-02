import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { problemFlag, refusedFlag, suggestionFlag } from '#/test/lot-flags'
import { render } from '#/test/render'
import { FlagLine } from './FlagLine'

function show(props: Partial<ComponentProps<typeof FlagLine>> = {}) {
  const handlers = {
    send: vi.fn(async () => ({})),
    onSettled: vi.fn(),
    onRefused: vi.fn(),
    onDirtyChange: vi.fn(),
    onDiscarded: vi.fn(),
    onGoneWithFocus: vi.fn(),
  }

  const line = (now: typeof props = {}) => (
    <FlagLine
      flag={problemFlag('lot')}
      name="Problem 2 of 3"
      open
      closed={false}
      canSettle
      readyNow={() => true}
      {...handlers}
      {...props}
      {...now}
    />
  )

  const { rerender } = render(line())
  return { ...handlers, again: (now: typeof props) => rerender(line(now)) }
}

describe('FlagLine', () => {
  it('names the line, and says which problem its button settles', () => {
    show()
    expect(screen.getByRole('group', { name: 'Problem 2 of 3' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Resolve' })).toHaveAccessibleDescription(
      problemFlag('lot').text,
    )
  })

  it('sends nothing when the read it shows went out of date as the button was pressed', async () => {
    const { send } = show({ flag: suggestionFlag('lot'), readyNow: () => false })
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(send).not.toHaveBeenCalled()
  })

  it('sends nothing again once it is closed, and can still be discarded', async () => {
    const send = vi.fn().mockRejectedValue(new Error('lost'))
    const { again, onDiscarded } = show({ flag: suggestionFlag('lot'), send })
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    await screen.findByText(/may not have been saved/)
    again({ open: false, closed: true })
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent(/can’t be sent again from here/)
    await userEvent.click(screen.getByRole('button', { name: 'Discard' }))
    expect(onDiscarded).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledOnce()
  })

  it('tells its lot of a refusal, but not of an outcome still unknown', async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(new Error('lost'))
      .mockRejectedValueOnce(refusedFlag('flag_closed'))
    const { onRefused, onDirtyChange } = show({ flag: suggestionFlag('lot'), send })
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(await screen.findByText(/may not have been saved/)).toBeVisible()
    expect(onRefused).not.toHaveBeenCalled()
    expect(onDirtyChange).toHaveBeenLastCalledWith(suggestionFlag('lot'), true)
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText(/already settled/)).toBeVisible()
    expect(onRefused).toHaveBeenCalledExactlyOnceWith({
      code: 'flag_closed',
      message: expect.stringMatching(/already settled/),
    })
    expect(onDirtyChange).toHaveBeenLastCalledWith(suggestionFlag('lot'), false)
  })

  it.each([
    ['a suggestion', suggestionFlag('lot'), 'Dismiss'],
    ['a problem', problemFlag('lot'), 'Resolve problem'],
  ])(
    'keeps focus on the button that settles %s while its outcome is unknown',
    async (_what, flag, label) => {
      const user = userEvent.setup()
      show({ flag, send: vi.fn().mockRejectedValue(new Error('lost')) })
      if (flag.kind === 'problem') {
        await user.click(screen.getByRole('button', { name: 'Resolve' }))
        await user.type(screen.getByRole('textbox'), 'Counted again.')
      }
      await user.click(screen.getByRole('button', { name: label }))
      expect(await screen.findByRole('button', { name: 'Try again' })).toHaveFocus()
      await user.keyboard('{Enter}')
      expect(await screen.findByRole('button', { name: 'Try again' })).toHaveFocus()
    },
  )

  it('brings the whole form into view when it opens, and again when a refusal makes it taller', async () => {
    const user = userEvent.setup()
    const scrolled: { of: Element; to: unknown }[] = []
    Element.prototype.scrollIntoView = function (this: Element, to) {
      scrolled.push({ of: this, to })
    }
    onTestFinished(() => {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
    })
    show({ send: vi.fn().mockRejectedValue(refusedFlag('batch_archived')) })
    expect(scrolled).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Resolve' }))
    const settle = screen.getByRole('button', { name: 'Resolve problem' })
    expect(scrolled).toEqual([{ of: expect.any(Element), to: { block: 'nearest' } }])
    expect(scrolled[0].of).toContainElement(settle)
    await user.type(screen.getByRole('textbox'), 'Counted again.')
    expect(scrolled).toHaveLength(1)
    await user.click(settle)
    await screen.findByRole('alert')
    expect(scrolled).toHaveLength(2)
  })
})
