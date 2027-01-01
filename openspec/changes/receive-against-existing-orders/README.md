# receive-against-existing-orders

Bench Intake adds a batch's lots to a purchase order that is already in InvenTree, made by a person or by the Python importer. Brief backlog item only.

Today a batch can only make an order of its own and add to that one ([purchase orders](../archive/2027-01-02-bi-005-purchase-order-support/design.md)). It finds an order again by the batch's own tag. When the supplier already has an order with the same number, the app says so, and nothing can be added to it.

To decide when this is planned:

- How the operator picks the order: by its number, from a list of the supplier's open orders, or both.
- Whether a lot is received on a line the order already has, or gets a new one. A line someone else made has its own quantity, price and supplier part, and may be partly received.
- What the app may change on an order it didn't make: its status, note, date and attachments.
- What two batches that add to one order do to each other, and which of them may complete it.
- How a round is checked again before it writes, since people also edit the order.
