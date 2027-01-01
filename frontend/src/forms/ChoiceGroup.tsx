import { useId } from 'react'
import styled from 'styled-components'
import { Small } from '#/components/ui/primitives'
import { space, typeVar } from '#/theme/generated/tokens'

type Props<T extends string> = {
  legend: string
  choices: readonly { id: T; label: string; help: string }[]
  value: T
  disabled: boolean
  onChange: (value: T) => void
}

/** One choice of a few, each with what it does, under a legend. */
export function ChoiceGroup<T extends string>({
  legend,
  choices,
  value,
  disabled,
  onChange,
}: Props<T>) {
  const id = useId()
  return (
    <Group>
      <legend>{legend}</legend>
      {choices.map((choice) => (
        <Choice key={choice.id}>
          <input
            type="radio"
            name={id}
            checked={value === choice.id}
            disabled={disabled}
            aria-labelledby={`${id}-${choice.id}`}
            aria-describedby={`${id}-${choice.id}-help`}
            onChange={() => onChange(choice.id)}
          />
          <span id={`${id}-${choice.id}`}>{choice.label}</span>
          <Small id={`${id}-${choice.id}-help`}>{choice.help}</Small>
        </Choice>
      ))}
    </Group>
  )
}

const Group = styled.fieldset`
  display: grid;
  gap: ${space[4]};
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
  legend {
    margin-bottom: ${space[3]};
    padding: 0;
    font-size: ${typeVar.small.size};
    font-weight: ${typeVar.bodyStrong.weight};
  }
`
const Choice = styled.label`
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: ${space[1]} ${space[4]};
  align-items: baseline;
  cursor: pointer;
  small {
    grid-column: 2;
  }
`
