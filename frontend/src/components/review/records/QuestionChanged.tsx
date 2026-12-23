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
