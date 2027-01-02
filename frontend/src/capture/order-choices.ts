/** What a purchase order does with its lots, as the settings and a conflict's question say it. */
export const RECEIVING = {
  legend: 'Receiving',
  choices: [
    {
      id: 'receive',
      label: 'Receive the lots on it',
      help: 'The order is placed, and each lot’s stock comes in against its line.',
    },
    {
      id: 'link',
      label: 'Only link their stock',
      help: 'Stock is added as usual and names the order, whose lines stay unreceived.',
    },
  ],
} as const

export const MISSING_SKU = {
  legend: 'Lots without a supplier part number',
  choices: [
    {
      id: 'link',
      label: 'Link without a line',
      help: 'Its stock names the order, which gets no line for it.',
    },
    {
      id: 'ask',
      label: 'Ask for the number',
      help: 'The lot can’t be prepared until Records has one.',
    },
    {
      id: 'placeholder',
      label: 'Use a placeholder',
      help: 'Its supplier part gets a made-up number that starts with NO-SKU-.',
    },
  ],
} as const
