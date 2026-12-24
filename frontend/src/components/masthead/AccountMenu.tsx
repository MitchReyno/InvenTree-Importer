import { AccountIcon, IconButton, Popover } from '#/components/ui'
import { useAccessControl } from '#/context'
import { AccountDetails } from './AccountDetails'

type AccountMenuProps = { open: boolean; onOpenChange: (open: boolean) => void }

/** The signed-in account behind one button; a development key has none. */
export function AccountMenu({ open, onOpenChange }: AccountMenuProps) {
  const access = useAccessControl()
  if (!access) {
    return null
  }

  return (
    <Popover
      label="Account"
      width="260px"
      open={open}
      onOpenChange={onOpenChange}
      trigger={<IconButton label="Account" icon={<AccountIcon />} />}
    >
      <AccountDetails onDone={() => onOpenChange(false)} />
    </Popover>
  )
}
