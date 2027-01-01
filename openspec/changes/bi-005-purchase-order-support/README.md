# bi-005-purchase-order-support

Future supervised purchase-order creation from retained batch order context, including reviewed supplier/order mapping, approval, execution and recovery. Brief backlog item only.

**Import archive on the order.** The CLI attaches a zip of the import's evidence to the purchase order. BI-043 left it out ([D8](../archive/2026-12-29-bi-043-import-parity-with-cli/design.md#d8-no-import-archive)), so it belongs here. A design that fits the app today, to check when this is planned:

- Preparation seals a list of the batch's present evidence files and notes, by digest, and reads no file.
- The zip is made from the stored files just before it is sent, store-only, in a fixed order and with fixed timestamps, so the same list gives the same bytes.
- The largest files are left out until it fits InvenTree's upload limit (10 MiB in 1.5.0), and the zip and the page name each one.
- The page shows what it holds, and the operator can leave it out.
