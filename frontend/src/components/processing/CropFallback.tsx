import styled from 'styled-components'

import { color, space, typeVar } from '#/theme/generated/tokens'

/** Shown on a history crop's stage when its image fails, such as after the photo is removed. */
export function CropFallback() {
  return (
    <Missing>
      <span aria-hidden="true">▧</span>
      The crop couldn’t be loaded
    </Missing>
  )
}

const Missing = styled.span`
  display: grid;
  place-content: center;
  justify-items: center;
  gap: ${space[2]};
  height: 100%;
  padding: ${space[2]};
  color: ${color.photoFg};
  font-size: ${typeVar.small.size};
  text-align: center;
`
