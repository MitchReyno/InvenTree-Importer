import { screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import { render } from '#/test/render'
import { WebPageLink } from './WebPageLink'

test('a cited page opens in a new tab under its title, or its address without one', () => {
  const url = 'https://example.com/lm358'
  render(
    <>
      <WebPageLink page={{ kind: 'web_page', url, title: 'LM358 datasheet' }} />
      <WebPageLink page={{ kind: 'web_page', url }} />
    </>,
  )
  for (const name of ['LM358 datasheet', url]) {
    const link = screen.getByRole('link', { name })
    expect(link).toHaveAttribute('href', url)
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  }
})

test('an address the contract refuses is only text', () => {
  render(<WebPageLink page={{ kind: 'web_page', url: 'javascript:alert(1)' }} />)

  expect(screen.getByText('javascript:alert(1)')).toBeVisible()
  expect(screen.queryByRole('link')).toBeNull()
})
