# bi-015-complete-design-refresh-backend

Backend for the design-refresh controls that `bi-014-apply-design-refresh` ships disabled. `bi-016-settings-debug-mode` (BI-016) takes over most of the Settings rows, and `bi-017-simplify-vm-agent-web-and-setup` (BI-017) the web research settings; this change keeps:

- the per-record "Fill descriptions for" switches, the supplier part description source and "Tag every Part with its batch name";
- description fields for manufacturer parts, supplier parts and agent-proposed companies, categories and parameter templates;
- reading existing manufacturer part, supplier part and location type descriptions;
- deleting written batch notes;
- Inventory questions that carry the existing record's fields (for the Inventory comparison). Answer options for questions moved to `bi-019-improve-agent-interaction` (BI-019).
