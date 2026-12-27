import { useState } from 'react'
import { Button, Small } from '#/components/ui'
import { useBatchCommands } from '#/context'
import { Input, Label } from '#/forms'

type Props = {
  /** The categories the picker already offers; reading one again would list it twice. */
  held: readonly { pk: string; label: string }[]
  disabled: boolean
}

/** Reads an InvenTree category into the batch by its ID, so the picker beside it can offer it. */
// TODO(#1407): the operator has to know the ID, as nothing reads or searches InvenTree's categories.
export function ReadCategory({ held, disabled }: Props) {
  const { observe } = useBatchCommands()
  const [pk, setPk] = useState('')
  const [reading, setReading] = useState(false)
  const [outcome, setOutcome] = useState('')
  const id = pk.trim()

  async function read() {
    const listed = held.find((item) => item.pk === id)
    if (listed) {
      setOutcome(`“${listed.label}” is already listed under Category.`)
      return
    }
    setReading(true)
    setOutcome('')
    const category = await observe('category', id)
    setReading(false)
    setOutcome(
      category
        ? `Read “${category.label}”. Choose it under Category.`
        : 'That category could not be read. Check the ID, and any message at the top of the page.',
    )
  }

  return (
    <>
      <Label>
        Category not listed? Its InvenTree ID
        <Input
          value={pk}
          inputMode="numeric"
          disabled={disabled || reading}
          onChange={(event) => {
            setPk(event.target.value)
            setOutcome('')
          }}
        />
      </Label>
      <div>
        <Button
          busy={reading}
          disabled={disabled || !/^[1-9][0-9]*$/.test(id)}
          onClick={() => void read()}
        >
          Read category
        </Button>
      </div>
      <Small role="status">{outcome}</Small>
    </>
  )
}
