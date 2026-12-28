import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { EffectAnswersDto } from '@invimport/contracts'
import { render } from '#/test/render'
import { contradictedStock, lostAnswers } from './fixtures/catalogue-round'
import { LostRecordAnswers } from './LostRecordAnswers'

const INVENTREE = 'https://inventree.example.test/'

function show(lost: Partial<NonNullable<EffectAnswersDto['lost']>> = {}, busy = false) {
  const answer = vi.fn()
  render(
    <LostRecordAnswers
      kind="create_stock"
      answers={lostAnswers(lost).lost!}
      lost={{ noun: 'stock item', look: 'a stock item', listPath: null }}
      targetUrl={INVENTREE}
      busy={busy}
      answer={answer}
    />,
  )
  return { answer, user: userEvent.setup() }
}

const input = () =>
  screen.getByRole('textbox', { name: 'ID or link of the stock item in InvenTree' })

describe('LostRecordAnswers', () => {
  it('checks the record whose ID or link is typed', async () => {
    const { answer, user } = show()
    expect(screen.getByRole('button', { name: 'Check it' })).toBeDisabled()
    await user.type(input(), `${INVENTREE}web/stock/item/42/{Enter}`)
    expect(answer).toHaveBeenCalledExactlyOnceWith({ kind: 'name_record', remote_pk: '42' })
  })

  it('says how to fix what it can’t read, and sends nothing', async () => {
    const { answer, user } = show()
    await user.type(input(), 'Tube 4')
    await user.click(screen.getByRole('button', { name: 'Check it' }))
    expect(input()).toBeInvalid()
    expect(screen.getByText('Enter the ID, such as 42, or the record’s link.')).toBeVisible()
    expect(answer).not.toHaveBeenCalled()
  })

  it('takes “Nothing was made” only once the server does, and says when that is', async () => {
    const { answer } = show({ not_made_ready: false, not_made_from: '2026-12-20T11:05:30.000Z' })
    expect(screen.getByRole('button', { name: 'Nothing was made' })).toBeDisabled()
    expect(screen.getByText(/so this can be answered from/)).toBeVisible()
    // The text shows no seconds, so it gives the minute after.
    expect(screen.getByRole('time')).toHaveAttribute('datetime', '2026-12-20T11:06:00.000Z')
    expect(answer).not.toHaveBeenCalled()
  })

  it('offers each item that may be the one, or that none is, with every ID shown', async () => {
    const { answer, user } = show(contradictedStock.effect_answers!.lost!)
    expect(screen.getByRole('link', { name: 'Stock item #7142' })).toHaveAttribute(
      'href',
      `${INVENTREE}web/stock/item/7142/`,
    )
    await user.click(screen.getByRole('button', { name: 'Use stock item #7138' }))
    expect(answer).toHaveBeenLastCalledWith({ kind: 'name_record', remote_pk: '7138' })
    await user.click(screen.getByRole('button', { name: 'Nothing was made: none of these is it' }))
    expect(answer).toHaveBeenLastCalledWith({
      kind: 'settle_not_made',
      not_these: ['7142', '7138'],
    })
  })

  it('says an answer settled nothing when InvenTree’s stock couldn’t be looked through', () => {
    show({ stock_unread: true })
    expect(screen.getByText(/looking through InvenTree’s stock didn’t finish/)).toBeVisible()
    expect(screen.getByRole('button', { name: 'Nothing was made' })).toBeEnabled()
  })

  it('takes no answer while another command is on its way', () => {
    show({}, true)
    expect(input()).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Nothing was made' })).toBeDisabled()
  })
})
