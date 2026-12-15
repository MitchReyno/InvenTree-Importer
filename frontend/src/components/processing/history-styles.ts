import styled from 'styled-components'

import { color, radius, space, typeVar } from '#/theme/generated/tokens'

/** A small caps label, such as "Current values" over values a record holds now. */
export const DetailLabel = styled.span`
  font-size: ${typeVar.label.size};
  font-weight: ${typeVar.label.weight};
  letter-spacing: ${typeVar.label.letterSpacing};
  text-transform: uppercase;
  color: ${color.muted};
`

export const Muted = styled.span`
  color: ${color.muted};
`

/** A history crop's box: constant, so an entry never changes height when its crop loads. */
export const EntryCrop = styled.span`
  display: block;
  /* literal-allowed: the history crop box from the photo-framing design */
  width: min(100%, 240px);
  height: 160px;
  overflow: hidden;
  border-radius: ${radius.thumb};
`

export const DetailList = styled.ul`
  display: grid;
  gap: ${space[2]};
  padding-left: ${space[5]};
`
