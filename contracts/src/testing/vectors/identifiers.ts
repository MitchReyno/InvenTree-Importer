/**
 * Company name pairs and whether Match treats them as one company. Match (`match/keys.ts`) and
 * the contracts' own test both run them against the one rule in `identifiers.ts`.
 */
export const COMPANY_VECTORS: readonly { left: string; right: string; agree: boolean }[] = [
  { left: 'Texas Instruments', right: 'TEXAS INSTRUMENTS INC.', agree: true },
  { left: 'Yageo Corporation', right: 'YAGEO', agree: true },
  { left: 'Diodes Incorporated', right: 'Diodes Inc.', agree: true },
  { left: 'Vishay', right: 'Vishay Siliconix', agree: true },
  { left: 'ON Semiconductor', right: 'ON', agree: true },
  { left: 'Texas Instruments', right: 'Texas', agree: true },
  { left: 'Micro Chip', right: 'Microchip', agree: true },
  { left: 'Philips NV', right: 'Philips', agree: true },
  { left: 'Bourns Technologies', right: 'Bourns', agree: true },
  { left: 'Analog Devices International', right: 'Analog Devices', agree: true },
  { left: 'Murata Group', right: 'Murata', agree: true },
  { left: 'TI', right: 'Texas Instruments', agree: false },
  { left: 'Motorola', right: 'Texas Instruments', agree: false },
  { left: 'Vishay', right: 'Yageo', agree: false },
  { left: '', right: 'Texas Instruments', agree: false },
  { left: 'NXP', right: 'NX', agree: false },
]

/** Part number pairs and whether Match treats them as one part number. */
export const PART_NUMBER_VECTORS: readonly { left: string; right: string; same: boolean }[] = [
  { left: ' rc0603fr-0710kl ', right: 'RC0603FR-0710KL', same: true },
  { left: '１Ｎ４１４８', right: '1N4148', same: true },
  { left: 'LM317\tT', right: 'LM317T', same: true },
  { left: '1N4148W-7-F', right: '1N4148W7F', same: false },
]
