import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { render } from '#/test/render'
import { ValueChipPopover } from './ValueChipPopover'

const base = { field: 'Packaging', value: 'Cut tape', confidence: 'low' as const, close: vi.fn() }

describe('ValueChipPopover', () => {
  it('warns of a value with no sources, and lists none', () => {
    render(
      <ValueChipPopover
        {...base}
        sources={{ count: 0, conflicting: 0 }}
        sourceList={<p>listed</p>}
      />,
    )

    expect(screen.getByText('Packaging · Cut tape')).toBeVisible()
    expect(screen.getByText('No sources.')).toBeVisible()
    expect(screen.queryByText('listed')).not.toBeInTheDocument()
  })

  it('puts the conflict before the sources, listing each value', () => {
    render(
      <ValueChipPopover
        {...base}
        sources={{ count: 2, conflicting: 2 }}
        sourceList={<p>listed</p>}
        conflicts={<p>each value</p>}
      />,
    )

    expect(screen.getByText('Sources conflict.')).toBeVisible()
    expect(screen.getByText('each value')).toBeVisible()
    expect(screen.queryByText('listed')).not.toBeInTheDocument()
  })

  it('closes before running an action, and offers only the actions given', async () => {
    const close = vi.fn()
    const edit = vi.fn(() => expect(close).toHaveBeenCalled())
    render(
      <ValueChipPopover
        {...base}
        close={close}
        sources={{ count: 1, conflicting: 0 }}
        onEdit={edit}
      />,
    )

    expect(screen.queryByRole('button', { name: 'Open evidence' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Edit value' }))
    expect(edit).toHaveBeenCalledOnce()
  })
})
