import { describe, expect, it } from 'vitest'
import type { ManualStage } from '#/manual/types'
import type { BatchRoute } from '#/navigation/batch-route'
import { manualStage, stageRoute } from './stage-route'

describe('manualStage', () => {
  it.each<[BatchRoute | null, ManualStage]>([
    [{ tab: 'review', view: 'lots' }, 'review'],
    [{ tab: 'review', view: 'map' }, 'capture'],
    [{ tab: 'changes', view: 'ready' }, 'approve'],
    [{ tab: 'changes', view: 'added' }, 'results'],
    [{ tab: 'capture' }, 'capture'],
    [null, 'capture'],
  ])('mounts for %o the %s screen', (route, stage) => {
    expect(manualStage(route)).toBe(stage)
  })
})

describe('stageRoute', () => {
  it('names the lot, preparation or run only when one is given', () => {
    expect(stageRoute('review', 'x')).toEqual({ tab: 'review', view: 'lots', lotId: 'x' })
    expect(stageRoute('approve', 'x')).toEqual({
      tab: 'changes',
      view: 'ready',
      preparationId: 'x',
    })
    expect(stageRoute('results', 'x')).toEqual({ tab: 'changes', view: 'added', runId: 'x' })
    expect(stageRoute('review')).toStrictEqual({ tab: 'review', view: 'lots' })
    expect(stageRoute('approve')).toStrictEqual({ tab: 'changes', view: 'ready' })
    expect(stageRoute('results')).toStrictEqual({ tab: 'changes', view: 'added' })
    expect(stageRoute('capture', 'x')).toEqual({ tab: 'capture' })
  })

  it.each<ManualStage>(['capture', 'review', 'approve', 'results'])(
    'leads back to the %s screen',
    (stage) => {
      expect(manualStage(stageRoute(stage))).toBe(stage)
    },
  )
})
