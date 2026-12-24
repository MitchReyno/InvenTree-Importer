import type { ComponentProps } from 'react'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { HeaderWorkDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { WORK_STATE } from '#/components/ui'
import { HEADER_FRESH_MS } from '#/header/observations'
import { headerRead, importRun, type ImportRun } from '#/test/header-work'
import { fixtureScope, render } from '#/test/render'
import { ActivityIndicator } from './ActivityIndicator'

const READ_AT = '2026-11-06T09:00:00.000Z'
const NOW = Date.parse(READ_AT) + 1000
const batch = testId('b', 1)

const read = (...states: ImportRun['state'][]): HeaderWorkDto =>
  headerRead({
    actor_id: fixtureScope.actorId,
    target_id: fixtureScope.targetId,
    target_context_id: fixtureScope.targetContextId,
    observed_at: READ_AT,
    work: states.map((state, index) =>
      importRun({ id: testId('a', index + 1), batch_id: batch, state }),
    ),
    active_sessions: [],
    paused_batches: [],
    paused_truncated: false,
    work_truncated: false,
    sessions_truncated: false,
  })

function show(props: Partial<ComponentProps<typeof ActivityIndicator>> = {}) {
  const onOpenChange = vi.fn()
  const { container } = render(
    <ActivityIndicator
      data={read()}
      unavailable={false}
      now={NOW}
      open={false}
      onOpenChange={onOpenChange}
      {...props}
    />,
  )

  /** The word a phone shows in place of the headline. */
  const short = () => container.querySelector('[data-short]')?.getAttribute('data-short')

  return { container, onOpenChange, short }
}

const steps = (container: HTMLElement) => container.querySelectorAll('[data-state]:not(button)')

const pill = () => screen.getByRole('button', { name: 'Workflow activity' })

test('an idle batch says so', () => {
  const { short } = show({ batchId: batch })
  expect(screen.getByRole('status')).toHaveTextContent('This batch · no agents working')
  expect(short()).toBe('Idle')
})

test('outside a batch the read can’t prove the app idle, so it isn’t called that', () => {
  const { short } = show()
  expect(screen.getByRole('status')).toHaveTextContent('Agent activity')
  expect(short()).toBe('Active')
  expect(screen.queryByText('Application-wide')).toBeNull()
})

test('before the first read a placeholder holds the word’s place', () => {
  const { container, short } = show({ data: undefined })
  expect(container.querySelector('[data-reading]')).toBeInTheDocument()
  expect(short()).toBeUndefined()
})

test('a failed read is unavailable, whatever it last said', () => {
  const { short } = show({ data: read('running'), unavailable: true })
  expect(screen.getByRole('status')).toHaveTextContent('Status unavailable')
  expect(short()).toBe('Unavailable')
})

test('an old read is stale', () => {
  const { short } = show({ now: Date.parse(READ_AT) + HEADER_FRESH_MS + 1 })
  expect(short()).toBe('Stale')
})

test('running work shows its steps, and describes the pill', () => {
  const { container } = show({ data: read('running') })
  expect(steps(container).length).toBeGreaterThan(0)
  expect(pill()).toHaveAccessibleDescription(/import/i)
  expect(screen.getByText('Application-wide')).toBeVisible()
})

test('a run needing a check keeps its word on a phone', () => {
  const { short } = show({ data: read('recovery_required'), batchId: batch })
  expect(short()).toBeTruthy()
  expect(pill()).toHaveAccessibleDescription(new RegExp(short()!.split(' ')[0]))
})

test('other jobs are counted beside the one named', () => {
  show({ data: read('running', 'queued', 'queued') })
  expect(pill()).toHaveAccessibleDescription(/2 more jobs/)
})

test('a phone hears each step’s state, which it can’t see named', () => {
  show({ data: read('running'), layout: 'phone' })
  expect(pill()).toHaveAccessibleDescription(/: \w+, /)
})

test('the condensed copy announces nothing and draws no steps', () => {
  const { container } = show({ data: read('running'), layout: 'condensed' })
  expect(screen.queryByRole('status')).toBeNull()
  expect(steps(container)).toHaveLength(0)
})

test('one other job is counted as one', () => {
  show({ data: read('running', 'queued') })
  expect(pill()).toHaveAccessibleDescription(/ 1 more job$/)
})

test('a lone job isn’t said to have others', () => {
  show({ data: read('running') })
  expect(pill()).not.toHaveAccessibleDescription(/more/)
})

test('a failure or wait shows its glyph, and running work a spinner', () => {
  const waiting = show({ data: read('recovery_required'), batchId: batch })
  const glyphs = Object.values(WORK_STATE).map(({ glyph }) => glyph)

  const shown = (container: HTMLElement) =>
    [...container.querySelectorAll('button > [aria-hidden="true"]')].map((mark) => mark.textContent)

  expect(shown(waiting.container).some((text) => glyphs.includes(text as never))).toBe(true)
  expect(waiting.container.querySelector('[data-worded]')).toBeNull()
  const running = show({ data: read('running') })
  expect(running.container.querySelector('[data-worded]')).toBeInTheDocument()
})

test('the phone’s pill always carries the agents mark', () => {
  const bar = show()
  expect(bar.container.querySelector('[data-ai-mark]')).toBeNull()
  const phone = show({ layout: 'phone' })
  expect(phone.container.querySelector('[data-ai-mark]')).toBeInTheDocument()
})

test('the pill opens its details', async () => {
  const { onOpenChange } = show()
  await userEvent.click(pill())
  expect(onOpenChange).toHaveBeenCalledWith(true)
})
