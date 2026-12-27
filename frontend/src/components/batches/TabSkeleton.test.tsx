import type { ReactElement } from 'react'
import { expect, test } from 'vitest'
import { CaptureSkeleton } from '#/components/capture/CaptureSkeleton'
import { ChangesSkeleton } from '#/components/changes/ChangesSkeleton'
import { ProcessingSkeleton } from '#/components/processing/ProcessingSkeleton'
import { RecordsSkeleton } from '#/components/review/records/RecordsSkeleton'
import { ReviewMapTabSkeleton } from '#/components/review/ReviewMapTabSkeleton'
import { ReviewSkeleton } from '#/components/review/ReviewSkeleton'
import type { BatchRoute } from '#/navigation/batch-route'
import { render } from '#/test/render'
import { TabSkeleton } from './TabSkeleton'

const html = (ui: ReactElement) => render(ui).container.innerHTML

const TABS: [BatchRoute, ReactElement][] = [
  [{ tab: 'capture' }, <CaptureSkeleton key="c" />],
  [{ tab: 'processing', step: 'overview' }, <ProcessingSkeleton key="o" view="overview" />],
  [{ tab: 'processing', step: 'images' }, <ProcessingSkeleton key="i" view="images" />],
  [{ tab: 'changes', view: 'ready' }, <ChangesSkeleton key="x" />],
  [{ tab: 'review', view: 'map' }, <ReviewMapTabSkeleton key="m" />],
  [{ tab: 'review', view: 'records' }, <RecordsSkeleton key="r" />],
  [{ tab: 'review', view: 'lots' }, <ReviewSkeleton key="l" />],
]

test.each(TABS)('%j waits behind its own skeleton', (route, skeleton) => {
  expect(html(<TabSkeleton route={route} />)).toBe(html(skeleton))
})

test('the skeletons told apart above do differ', () => {
  expect(new Set(TABS.map(([, skeleton]) => html(skeleton))).size).toBe(TABS.length)
})
