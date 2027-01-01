import type { ReviewReadFailure } from '#/context'
import { Banner, Button } from '#/components/ui'

/** Why a dialog's commands wait, said in it as the page's own notice is behind. */
export function ReviewUnread({ failure }: { failure: ReviewReadFailure | null }) {
  return (
    <div role="status">
      {failure && (
        <Banner
          tone="bad"
          action={
            <Button size="sm" disabled={failure.reading} onClick={failure.retry}>
              Try now
            </Button>
          }
        >
          The batch’s review can’t be read right now, so this can’t be saved yet. What you chose is
          kept.
        </Banner>
      )}
    </div>
  )
}
