import { Button, Small } from '#/components/ui'

/** Shown when the question changed after the operator began an answer, which then waits for them. */
export function QuestionChanged({ disabled, onCheck }: { disabled: boolean; onCheck: () => void }) {
  return (
    <div role="status">
      <Small>
        This question changed after you began answering it. Check your answer against it as it is
        now.
      </Small>
      <Button disabled={disabled} onClick={onCheck}>
        I’ve checked my answer
      </Button>
    </div>
  )
}

/** Shown when the question closed while an answer to it was unsaved, so there is nothing to send. */
export function QuestionEnded({
  disabled,
  onDiscard,
}: {
  disabled: boolean
  onDiscard: () => void
}) {
  return (
    <div role="status">
      <Small>
        This question is no longer open, so your answer can’t be sent. Edit the value itself if it
        still needs changing.
      </Small>
      <Button disabled={disabled} onClick={onDiscard}>
        Discard my answer
      </Button>
    </div>
  )
}
