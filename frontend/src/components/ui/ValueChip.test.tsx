import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ValueChip } from './ValueChip'

describe('ValueChip', () => {
  it('shows the level and the number of sources, with both in its name and tooltip', () => {
    render(
      <ValueChip
        field="Resistance"
        value="10 kΩ"
        confidence="high"
        sources={{ count: 2, conflicting: 0 }}
      />,
    )
    const chip = screen.getByRole('button', {
      name: 'Resistance: High confidence, 2 sources. Show details.',
    })

    expect(chip).toHaveTextContent(/^High2 sources$/)
    expect(chip).toHaveAttribute('title', 'High confidence · 2 sources')
  })

  it('says one source in the singular', () => {
    render(
      <ValueChip
        field="Quantity"
        value="500"
        confidence="medium"
        sources={{ count: 1, conflicting: 0 }}
      />,
    )

    expect(screen.getByRole('button')).toHaveTextContent(/^Medium1 source$/)
  })

  it('marks a value with no sources with ! in the sources half, not by colour alone', () => {
    render(
      <ValueChip
        field="Date code"
        value="9834"
        confidence="high"
        sources={{ count: 0, conflicting: 0 }}
      />,
    )
    const chip = screen.getByRole('button', {
      name: 'Date code: High confidence, no sources. Show details.',
    })

    expect(chip).toHaveTextContent(/^High!No sources$/)
    expect(within(chip).getByText('!')).toHaveAttribute('aria-hidden', 'true')
  })

  it('marks a conflict with × and how many values conflict', () => {
    render(
      <ValueChip
        field="MPN"
        value="LM337T"
        confidence="medium"
        sources={{ count: 1, conflicting: 2 }}
      />,
    )
    const chip = screen.getByRole('button', {
      name: 'MPN: Medium confidence, sources conflict, 2 different values. Show details.',
    })

    expect(chip).toHaveTextContent(/^Medium×2 values conflict$/)
    expect(chip).toHaveAttribute('title', 'Medium confidence · 2 values conflict')
  })

  it.each([
    [{ count: 2, conflicting: 0 }, 'high', /^High2$/, 'High confidence · 2 sources'],
    [{ count: 0, conflicting: 0 }, 'medium', /^Medium!0$/, 'Medium confidence · No sources'],
    [{ count: 3, conflicting: 2 }, 'medium', /^Medium×2$/, 'Medium confidence · 2 values conflict'],
  ] as const)(
    'shortens the sources half to a number in the compact form',
    (sources, level, text, title) => {
      render(<ValueChip field="Value" value="x" confidence={level} sources={sources} compact />)
      const chip = screen.getByRole('button')

      expect(chip).toHaveTextContent(text)
      expect(chip).toHaveAttribute('title', title)
    },
  )

  it('shows the level, the reason and the sources in its details, and returns focus on Escape', async () => {
    const user = userEvent.setup()
    render(
      <ValueChip
        field="Resistance"
        value="10 kΩ"
        confidence="high"
        sources={{ count: 2, conflicting: 0 }}
        why="Read “RES 10K 1%” from the label; the packing slip says 10K too."
        sourceList={<span>Packet A · front, label crop</span>}
      />,
    )
    const chip = screen.getByRole('button')
    await user.click(chip)

    const details = await screen.findByRole('dialog', {
      name: 'Resistance: confidence and sources',
    })
    expect(details).toHaveTextContent('Resistance · 10 kΩ')
    expect(details).toHaveTextContent('High confidence')
    expect(details).toHaveTextContent('Read “RES 10K 1%” from the label')
    expect(details).toHaveTextContent('2 sources')
    expect(details).toHaveTextContent('Packet A · front, label crop')

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(chip).toHaveFocus()
  })

  it('warns in its details when the value has no sources', async () => {
    const user = userEvent.setup()
    render(
      <ValueChip
        field="Date code"
        value="9834"
        confidence="high"
        sources={{ count: 0, conflicting: 0 }}
      />,
    )
    await user.click(screen.getByRole('button'))

    const details = await screen.findByRole('dialog')
    expect(details).toHaveTextContent('No sources.')
    expect(details).toHaveTextContent('Check it against the evidence.')
  })

  it('lists the values in conflict in its details', async () => {
    const user = userEvent.setup()
    render(
      <ValueChip
        field="MPN"
        value="LM337T"
        confidence="medium"
        sources={{ count: 1, conflicting: 2 }}
        conflicts={<span>LM317T · from Examine</span>}
      />,
    )
    await user.click(screen.getByRole('button'))

    const details = await screen.findByRole('dialog')
    expect(details).toHaveTextContent('Sources conflict.')
    expect(details).toHaveTextContent('2 different values')
    expect(details).toHaveTextContent('LM317T · from Examine')
  })

  it('closes before running Open evidence or Edit value', async () => {
    const user = userEvent.setup()
    const open = vi.fn()
    const edit = vi.fn()
    render(
      <ValueChip
        field="Quantity"
        value="500"
        confidence="medium"
        sources={{ count: 1, conflicting: 0 }}
        onOpen={open}
        onEdit={edit}
      />,
    )
    await user.click(screen.getByRole('button'))
    await user.click(await screen.findByRole('button', { name: 'Open evidence' }))

    expect(open).toHaveBeenCalledOnce()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    await user.click(screen.getByRole('button', { name: /^Quantity:/ }))
    await user.click(await screen.findByRole('button', { name: 'Edit value' }))
    expect(edit).toHaveBeenCalledOnce()
  })
})
