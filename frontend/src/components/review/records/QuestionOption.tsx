import { useId } from 'react'
import styled from 'styled-components'
import { Button, Small } from '#/components/ui'
import { space } from '#/theme/generated/tokens'

type Props = {
  option: { label: string; detail?: string }
  disabled: boolean
  onChoose: () => void
}

/** One value a question offers, with the confidence, sources and reason behind it. */
export function QuestionOption({ option, disabled, onChoose }: Props) {
  const detail = useId()
  return (
    <Option>
      <Button
        disabled={disabled}
        aria-describedby={option.detail ? detail : undefined}
        onClick={onChoose}
      >
        {option.label}
      </Button>
      {option.detail && <Small id={detail}>{option.detail}</Small>}
    </Option>
  )
}

const Option = styled.div`
  display: grid;
  justify-items: start;
  gap: ${space[1]};
`
