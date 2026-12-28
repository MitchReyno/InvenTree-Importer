# automatic-ipn-numbers

Bench Intake gives a new Part an internal part number (IPN) automatically, as the Python importer does. Brief backlog item only.

Today the app sets an IPN only when the operator gives one. The importer numbers each new Part from its category's prefix, such as `RES-00042`, and keeps those prefixes in `backend/config/categories.yaml`, which the app doesn't read. A category without a prefix gets `MISC`, and an import line that names an existing Part's IPN uses that Part. BI-043 left this out ([open decision](../archive/2026-12-29-bi-043-import-parity-with-cli/proposal.md)).

To decide when this is planned:

- Where the prefixes live: in InvenTree, or in a setting of the app.
- What gives the next number when two rounds, or the importer and the app, create Parts at once. InvenTree can refuse a duplicate IPN.
- Whether the operator sees and can change the number before approving.
