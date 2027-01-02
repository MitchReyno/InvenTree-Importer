import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ComponentType } from 'react'
import { PAGE_PROBLEM } from '#/test/page-client'

/**
 * Every proof page, mounted at each address that changes what it reads. A page answers through
 * `pageClient`, which writes to the console when a request or reply breaks its contract.
 */

const PAGES = import.meta.glob<Record<string, ComponentType>>('./**/fixtures/*Proof.tsx')

const BATCH = '10000000-0000-4000-8000-000000000001'

const batchViews = [
  '',
  'capture',
  'processing/overview',
  'review/lots',
  'review/map',
  'review/records',
  'changes/ready',
  'changes/added',
].map((tab) => tab && `${BATCH}/${tab}`)

/** Each step's session page, for the jobs `ProcessingProof` gives it. */
const sessionPages = [
  ['examine', '05'],
  ['research', '03'],
  ['images', '04'],
].map(
  ([step, job]) => `${BATCH}/processing/${step}/sessions/60000000-0000-4000-8000-0000000000${job}`,
)

/** The views each page is mounted at, by query. A page not listed has one view and reads no query. */
const ADDRESSES: Record<string, Record<string, string[]>> = {
  BatchCaptureProof: { '': batchViews, '?agents': batchViews },
  ChangesProof: { '': batchViews },
  ProcessingProof: {
    '': [
      'overview',
      'examine',
      'research',
      'images',
      'match',
      'agents',
      'agents-heyyy',
      ...sessionPages,
    ],
    '?groups': ['overview', 'research', 'images', 'agents', sessionPages[1]!],
    '?images=interrupted': ['overview', 'images', 'agents', sessionPages[2]!],
    '?images=vm-crash': ['overview', 'images', 'agents', sessionPages[2]!],
    '?examined': ['overview', 'examine', sessionPages[0]!],
    '?models=gone': ['overview', 'images'],
  },
  RecordsProof: { '': batchViews },
  SettingsProof: {
    '': [
      'settings',
      'settings/inventree',
      'settings/defaults',
      'settings/appearance',
      'settings/developer',
    ],
    '?models=reading': ['settings'],
    '?models=failed': ['settings'],
    '?models=builtin': ['settings'],
    '?models=stale': ['settings'],
    '?models=gone': ['settings'],
    '?models=setup_token': ['settings'],
  },
}

const problems: string[] = []

beforeEach(() => {
  problems.length = 0
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
  vi.spyOn(console, 'error').mockImplementation((...args) => {
    const line = args.map(String).join(' ')
    if (line.startsWith(PAGE_PROBLEM) && !problems.includes(line)) {
      problems.push(line)
    }
  })
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/')
})

const settle = () => act(() => vi.advanceTimersByTimeAsync(2000))

const cases = Object.entries(PAGES).flatMap(([path, load]) => {
  const name = path.split('/').at(-1)!.replace('.tsx', '')
  return Object.entries(ADDRESSES[name] ?? { '': [''] }).map(([query, views]) => ({
    name,
    query,
    views,
    load,
  }))
})

/** Presses a button as a reader would, then lets what it asks for arrive. */
async function press(name: string | RegExp) {
  fireEvent.click(screen.getByRole('button', { name }))
  await settle()
}

async function open(name: string) {
  const path = Object.keys(PAGES).find((page) => page.endsWith(`/${name}.tsx`))!
  const Page = (await PAGES[path]!())[name]!
  render(<Page />)
  await settle()
}

describe('the proof pages', () => {
  it.each(cases)('$name $query shows only what the contracts accept', async (page) => {
    window.history.replaceState(null, '', `/${page.query}`)
    if (page.query) {
      // A page reads its query as it loads. Its new copy brings its own styles.
      vi.resetModules()
      document.head.replaceChildren()
    }
    const Page = (await page.load())[page.name]!

    for (const view of page.views) {
      window.history.replaceState(null, '', `/${page.query}#${view}`)
      render(<Page />)
      await settle()
      expect(document.body).not.toBeEmptyDOMElement()
      cleanup()
    }
    expect(problems).toEqual([])
  })

  it('HeaderStatusProof shows only what the contracts accept in every scenario', async () => {
    await open('HeaderStatusProof')
    const scenarios = screen.getAllByRole('button', { name: /^Show .* state$/ })
    expect(scenarios).toHaveLength(12)
    for (const scenario of scenarios) {
      fireEvent.click(scenario)
      await settle()
    }
    expect(problems).toEqual([])
  })

  it('ChangesProof shows only what the contracts accept as a round is approved', async () => {
    window.history.replaceState(null, '', `/#${BATCH}/changes/ready`)
    await open('ChangesProof')
    await press(/^Approve 3 lots/)
    await press('Queue supervised apply')
    expect(problems).toEqual([])
  })
})
