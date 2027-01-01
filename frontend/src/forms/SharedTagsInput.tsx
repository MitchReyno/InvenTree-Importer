import { useEffect, useId, useRef, useState } from 'react'
import styled from 'styled-components'
import { tagKey } from '@invimport/contracts'
import { color, radius, size, space, typeVar } from '#/theme/generated/tokens'
import { media } from '#/components/ui/media'
import { Small } from '#/components/ui/primitives'
import { CheckboxLabel, Input } from './inputs'
import { VisuallyHidden } from '#/components/ui/VisuallyHidden'

export type SharedTags = { manual: string[]; auto: boolean }

const MAX_TAGS = 32
const MAX_TAG_CHARACTERS = 100

type Props = {
  value: SharedTags
  onChange: (value: SharedTags) => void
  /** Reports typed text not yet added as a tag, so navigation can protect it. */
  onPendingChange?: (pending: boolean) => void
  disabled?: boolean
}

/**
 * Manual shared tags are exact human values; Auto independently asks for reviewed suggestions.
 * Duplicates are compared case-insensitively and the first spelling is kept.
 */
export function SharedTagsInput({ value, onChange, onPendingChange, disabled = false }: Props) {
  const id = useId()
  const [draft, setDraft] = useState('')
  const [problem, setProblem] = useState('')
  const composing = useRef(false)
  const notify = useRef(onPendingChange)
  notify.current = onPendingChange
  useEffect(() => () => notify.current?.(false), [])

  // Reported from the input event itself, so navigation sees pending text before effects flush.
  function changeDraft(next: string) {
    setDraft(next)
    notify.current?.(next.trim().length > 0)
  }

  const full = value.manual.length >= MAX_TAGS

  function add(text = draft) {
    const tag = text.trim()
    if (!tag) {
      return
    }
    const existing = value.manual.find((item) => tagKey(item) === tagKey(tag))
    if (existing) {
      setProblem(`“${existing}” is already a tag.`)
      return
    }
    setProblem('')
    changeDraft('')
    onChange({ ...value, manual: [...value.manual, tag] })
  }

  return (
    <Tags role="group" aria-labelledby={`${id}-title`}>
      <Title id={`${id}-title`}>Shared part tags</Title>
      <TagRow>
        {value.manual.length > 0 && (
          <Chips>
            {value.manual.map((tag) => (
              <Chip key={tag}>
                {tag}
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={`Remove tag ${tag}`}
                  onClick={() =>
                    onChange({ ...value, manual: value.manual.filter((item) => item !== tag) })
                  }
                >
                  ×
                </button>
              </Chip>
            ))}
          </Chips>
        )}
        <TagLabel>
          <VisuallyHidden>Add a tag to every Part</VisuallyHidden>
          <TagInput
            placeholder="Add a tag"
            value={draft}
            disabled={disabled || full}
            maxLength={MAX_TAG_CHARACTERS}
            aria-describedby={`${id}-help`}
            aria-invalid={problem ? true : undefined}
            onChange={(event) => {
              setProblem('')
              const next = event.target.value
              if (next.endsWith(',') && !composing.current) {
                changeDraft(next.slice(0, -1))
                add(next.slice(0, -1))
              } else {
                changeDraft(next)
              }
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                add()
              }
            }}
            onCompositionStart={() => {
              composing.current = true
            }}
            onCompositionEnd={(event) => {
              composing.current = false
              const text = event.currentTarget.value
              if (text.endsWith(',')) {
                changeDraft(text.slice(0, -1))
                add(text.slice(0, -1))
              }
            }}
            onBlur={() => add()}
          />
        </TagLabel>
      </TagRow>
      {problem && <Small role="alert">{problem}</Small>}
      <Small id={`${id}-help`}>
        Press Enter or comma to add. <span>{`${value.manual.length} of ${MAX_TAGS} tags`}</span>
      </Small>
      <CheckboxLabel>
        <input
          type="checkbox"
          checked={value.auto}
          disabled={disabled}
          aria-describedby={`${id}-auto-help`}
          onChange={(event) => onChange({ ...value, auto: event.target.checked })}
        />
        Also suggest tags automatically
      </CheckboxLabel>
      <Small id={`${id}-auto-help`}>
        Research suggests tags for each new Part, for you to add in Review. A Part whose Research
        has finished gets suggestions only after Start fresh.
      </Small>
    </Tags>
  )
}

const Tags = styled.div`
  display: grid;
  gap: ${space[4]};
  min-width: 0;
`
const Title = styled.span`
  font-size: ${typeVar.small.size};
  font-weight: ${typeVar.bodyStrong.weight};
`
const TagRow = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: ${space[3]};
  min-width: 0;
`
const TagLabel = styled.label`
  display: flex;
  min-width: 0;
`
const TagInput = styled(Input)`
  width: 140px;
  max-width: 100%;
`
const Chips = styled.ul`
  display: flex;
  flex-wrap: wrap;
  gap: ${space[3]};
  margin: 0;
  padding: 0;
  list-style: none;
`
const Chip = styled.li`
  display: inline-flex;
  align-items: center;
  gap: ${space[2]};
  max-width: 100%;
  padding: ${space[1]} ${space[1]} ${space[1]} 9px;
  border-radius: ${radius.pill};
  background: ${color.surface2};
  color: ${color.fg};
  font-size: ${typeVar.pill.size};
  overflow-wrap: anywhere;
  button {
    min-width: ${size.control};
    min-height: ${size.control};
    ${media.compact} {
      min-width: ${size.touch};
      min-height: ${size.touch};
    }
    border: none;
    border-radius: ${radius.pill};
    background: transparent;
    color: ${color.muted};
    cursor: pointer;
  }
`
