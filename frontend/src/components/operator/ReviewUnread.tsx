import type { ReviewReadFailure } from '#/context'
import { Banner, Button } from '#/components/ui'

/** Why a dialog's commands wait, for its pinned notice, as the page's own is behind it. */
export function ReviewUnread({ failure }: { failure: ReviewReadFailure }) {
  return (
    <div role="status">
      <Banner
        tone="bad"
        action={
          <Button size="sm" disabled={failure.reading} onClick={failure.retry}>
            Try now
          </Button>
        }
      >
        The batch’s review can’t be read right now. Anything you haven’t saved is kept.
      </Banner>
    </div>
  )
}
