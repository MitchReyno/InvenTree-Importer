/** Plain decimals, such as `12.50`, worked out without a rounding step. */
function scaled(value: string) {
  if (!/^\d+(\.\d+)?$/.test(value)) {
    throw new Error('decimal_invalid')
  }
  const [whole, fraction = ''] = value.split('.')
  return { digits: BigInt(whole + fraction), places: fraction.length }
}

function plain(digits: bigint, places: number) {
  const text = digits.toString().padStart(places + 1, '0')
  const whole = text.slice(0, text.length - places)
  const fraction = text.slice(text.length - places).replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : whole
}

/** `value` ÷ `by`, or null when that isn't exact within `places` decimals. */
export function exactQuotient(value: string, by: string, places: number): string | null {
  const [left, right] = [scaled(value), scaled(by)]
  const divisor = right.digits * 10n ** BigInt(left.places)
  if (divisor === 0n) {
    return null
  }
  const dividend = left.digits * 10n ** BigInt(right.places + places)
  return dividend % divisor === 0n ? plain(dividend / divisor, places) : null
}

/** `value` × `by`, or null when that needs more than `places` decimals. */
export function exactProduct(value: string, by: string, places: number): string | null {
  const [left, right] = [scaled(value), scaled(by)]
  const product = plain(left.digits * right.digits, left.places + right.places)
  return (product.split('.')[1] ?? '').length <= places ? product : null
}

/** The same amount however it is written: `1.50` is `1.5`. */
export function sameDecimal(left: string, right: string) {
  const [one, other] = [scaled(left), scaled(right)]
  return plain(one.digits, one.places) === plain(other.digits, other.places)
}
