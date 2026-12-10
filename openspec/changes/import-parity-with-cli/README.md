# import-parity-with-cli

Bring what the Python CLI (`invimport import-stock`) writes into Bench Intake's apply, so an import made in the app records as much as one made with the CLI. The app's stock create sends only the Part, quantity, location and barcode (`intake-server/src/execution/effects/effects-body.ts`), and a new Part only its name, category and tags. This is BI-043.

Not planned yet. Plan it in full when it is picked up, and decide which of these the app should take on.

## What the CLI writes that the app does not

From [`backend/README.md`](../../../backend/README.md#import-stock):

- **Stock details:** batch, tags (including `nsn:` tags and new-old-stock labels), packaging with its seal state, condition as stock status, notes and unit price.
- **Category creation:** an unknown category is created on the server and in `categories.yaml` together, after near matches are offered. Parameter templates likewise.
- **Datasheets:** attached to the ManufacturerPart as well as the Part, URL mirroring, and page ranges cut out with the full document beside them.
- **Provenance:** a JSON attachment on each record created or changed, naming the sources behind each fact.
- **The import archive:** the import's evidence zipped onto its purchase orders, or its supplier when there is none.
- **Existing Parts:** adding or changing parameters on a Part already on the server ("Changing fields of an existing Part is not supported yet" in the app).

Purchase orders and their invoice scans stay with BI-005 (`purchase-order-support`), and descriptions with BI-015 (`complete-design-refresh-backend`).

## Related

- BI-042 (`write-to-real-inventree`): writing to a real server at all. These details can be built and tested on the fake first.
