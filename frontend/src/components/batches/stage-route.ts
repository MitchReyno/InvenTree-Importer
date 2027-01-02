import type { ManualStage } from '#/manual/types'
import type { BatchRoute } from '#/navigation/batch-route'

/** The screen each Review and Changes route mounts until their redesigns replace them. */
export function manualStage(route: BatchRoute | null): ManualStage {
  if (route?.tab === 'review' && route.view === 'lots') {
    return 'review'
  }
  if (route?.tab === 'changes') {
    return route.view === 'ready' ? 'approve' : 'results'
  }

  return 'capture'
}

/** The route that opens a screen, on one lot, preparation or run when it is given. */
export function stageRoute(stage: ManualStage, resourceId?: string): BatchRoute {
  switch (stage) {
    case 'review':
      return resourceId
        ? { tab: 'review', view: 'lots', lotId: resourceId }
        : { tab: 'review', view: 'lots' }
    case 'approve':
      return resourceId
        ? { tab: 'changes', view: 'ready', preparationId: resourceId }
        : { tab: 'changes', view: 'ready' }
    case 'results':
      return resourceId
        ? { tab: 'changes', view: 'added', runId: resourceId }
        : { tab: 'changes', view: 'added' }
    case 'capture':
      return { tab: 'capture' }
  }
}
