/** A valid body for each order send, which a test changes to one that must be refused. */
export const ORDER_TAG = `bench-order-${'0a'.repeat(12)}`

export const ORDER = {
  supplier: '4',
  description: 'Bench Intake: March & April',
  supplier_reference: 'SO <1001',
  creation_date: '2026-11-30',
  order_currency: 'AUD',
  tags: [ORDER_TAG],
}

export const LINE = {
  order: '7',
  part: '5',
  quantity: '2.5',
  reference: `bench-line-${'1b'.repeat(16)}`,
  merge_items: false,
  auto_pricing: false,
  purchase_price: '0.25',
  purchase_price_currency: 'AUD',
}

export const ORDER_NOTE = {
  model_type: 'purchaseorder',
  model_id: 7,
  title: 'Order notes',
  content: '<p>Paid</p>',
}

/** What a receipt says of its item, but for the lot's own key. */
export const RECEIVED = {
  line_item: '9',
  quantity: '2',
  location: '3',
  status: 10,
  batch_code: '9402',
  packaging: 'Tube',
}
