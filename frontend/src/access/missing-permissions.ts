/** InvenTree's names for what its rulesets cover. */
const RULESETS: Record<string, string> = {
  part: 'Parts',
  part_category: 'Part categories',
  stock: 'Stock',
  stock_location: 'Stock locations',
  purchase_order: 'Purchase orders',
}

const spelled = (ruleset: string) =>
  (ruleset.charAt(0).toUpperCase() + ruleset.slice(1)).replaceAll('_', ' ')

/** Missing permissions, such as `stock.change`, listed under what each is for. */
export function missingByRuleset(missing: readonly string[]) {
  const permissions = new Map<string, string[]>()
  for (const role of missing) {
    const [ruleset, permission] = role.split('.')
    permissions.set(ruleset, [...(permissions.get(ruleset) ?? []), permission])
  }
  return [...permissions].map(([ruleset, names]) => ({
    ruleset,
    label: RULESETS[ruleset] ?? spelled(ruleset),
    permissions: names.join(', '),
  }))
}
