import { useEffectEvent, useLayoutEffect, useRef } from 'react'
import { Button } from '#/components/ui'

/** Retries a failed read, and says when it went while it had focus. */
export function RetryButton({
  retrying,
  retry,
  onGone,
}: {
  retrying: boolean
  retry: () => void
  onGone: () => void
}) {
  const button = useRef<HTMLButtonElement>(null)
  const gone = useEffectEvent(onGone)
  // Run just before the button leaves the page, whichever read took it away.
  useLayoutEffect(() => {
    const shown = button.current

    return () => {
      if (shown && document.activeElement === shown) {
        gone()
      }
    }
  }, [])

  return (
    <Button
      ref={button}
      size="sm"
      aria-disabled={retrying || undefined}
      onClick={retrying ? undefined : retry}
    >
      {retrying ? 'Trying again…' : 'Try again'}
    </Button>
  )
}
