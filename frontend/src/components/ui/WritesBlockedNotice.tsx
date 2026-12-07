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
          : blocked === 'history_changed'
            ? 'Intake’s database was restored from a backup, so this page’s data is out of date and nothing can be saved. Copy any unsaved input you need, then load the restored data.'
            : 'Intake is running without its database, so changes can’t be saved. Copy any input you need to keep.'}
      </Banner>
    </div>
  )
}
