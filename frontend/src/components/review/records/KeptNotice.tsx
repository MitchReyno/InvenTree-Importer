import { Banner, Button } from '#/components/ui'

type Props = {
  /** What changed, as a sentence. */
  why: string
  onDiscard: () => void
}

/** Says why a form with unsaved work can't be saved any more, and lets the operator drop it. */
export function KeptNotice({ why, onDiscard }: Props) {
  return (
    <div role="alert">
      <Banner
        tone="warn"
        action={
          <Button size="sm" variant="ghost" onClick={onDiscard}>
            Discard this change
          </Button>
        }
      >
        {why} Your unsaved change is kept here, but it can’t be saved. Copy anything you still need
        before you discard it.
      </Banner>
    </div>
  )
}
