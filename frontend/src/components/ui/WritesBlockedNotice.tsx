import { useWritesBlocked } from '#/context/WriteGateContext'
import { Banner } from './Banner'

/**
 * Why this page can no longer save, while it can't. The app shows it above the page, and every
 * modal shows it too, since an open modal hides the page behind it.
 */
export function WritesBlockedNotice() {
  const blocked = useWritesBlocked()
  if (blocked === null) {
    return null
  }

  return (
    <div role="alert">
      <Banner tone="warn">
        {blocked === 'update_required'
          ? 'This app needs an update, so it can no longer save changes. Copy or discard your unsaved input, then reload the page.'
          : 'Intake is running without its database, so changes can’t be saved. Copy any input you need to keep.'}
      </Banner>
    </div>
  )
}
