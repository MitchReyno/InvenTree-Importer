import { components, type GroupBase, type MenuProps } from 'react-select'
import styled from 'styled-components'
import type { CatalogueCheck } from '#/catalogue/check'
import { LastChecked } from '#/components/ui/LastChecked'
import { space } from '#/theme/generated/tokens'

/** react-select's menu with, at its foot, when its options were last read from InvenTree. */
export function CheckedMenu<O>(props: MenuProps<O, false, GroupBase<O>>) {
  const { check } = props.selectProps as { check?: CatalogueCheck }

  return (
    <components.Menu {...props}>
      <>
        {props.children}
        {check && (
          <Foot>
            <LastChecked {...check} />
          </Foot>
        )}
      </>
    </components.Menu>
  )
}

const Foot = styled.div`
  padding: ${space[2]} ${space[4]};
`
