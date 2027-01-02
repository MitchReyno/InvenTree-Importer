import type { ReactNode } from 'react'
import styled from 'styled-components'
import { color, radius, size, space, typeVar } from '#/theme/generated/tokens'
import { media } from '#/components/ui/media'

export type Option = { id: string; title: string; detail?: string }

type OptionRowProps = {
  name: string
  /** Names the radio group when it isn't already inside a labelled fieldset. */
  legend?: string
  options: Option[]
  /** Offered last, so the operator is never forced into a wrong answer. */
  escape?: Option & {
    /** A field beside its title, such as for another number. */ field?: ReactNode
  }
  value: string | undefined
  onChange: (id: string) => void
}

export function OptionRow({ name, legend, options, escape, value, onChange }: OptionRowProps) {
  const offered: NonNullable<OptionRowProps['escape']>[] = escape ? [...options, escape] : options

  return (
    <Options role={legend ? 'radiogroup' : undefined} aria-label={legend}>
      {offered.map((option) => (
        <Offered key={option.id}>
          <Choice>
            <input
              type="radio"
              name={name}
              value={option.id}
              checked={value === option.id}
              onChange={() => onChange(option.id)}
            />
            <span>
              <strong>{option.title}</strong>
              {option.detail && <Detail>{option.detail}</Detail>}
            </span>
          </Choice>
          {option.field && <Beside>{option.field}</Beside>}
        </Offered>
      ))}
    </Options>
  )
}

const Options = styled.div`
  display: flex;
  flex-direction: column;
  gap: ${space[3]};
`

const Offered = styled.div`
  border: 1px solid ${color.lineStrong};
  border-radius: ${radius.btn};
  background: ${color.surface};
  /* A long unbroken label or detail wraps inside the card. */
  overflow-wrap: anywhere;
  &:has(input:checked) {
    border-color: ${color.accent};
    background: ${color.accentWeak};
  }
`

const Choice = styled.label`
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr);
  align-items: start;
  gap: ${space[5]};
  padding: calc(${space[5]} - 1px) calc(${space[6]} - 1px);
  cursor: pointer;
  input {
    margin-top: 3px;
  }
  ${media.compact} {
    min-height: ${size.touch};
  }
`

/** Under its title, past the radio. */
const Beside = styled.div`
  padding: 0 ${space[6]} ${space[5]} calc(${space[6]} + 18px + ${space[5]});
`

const Detail = styled.span`
  display: block;
  font-size: ${typeVar.small.size};
  color: ${color.muted};
`
