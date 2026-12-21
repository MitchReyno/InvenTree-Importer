## REMOVED Requirements

### Requirement: Inventory step page

**Reason**: Only a batch whose Examine lead input is earlier than `/7`, or one with no lead under a configuration that does not seal `/7`, has an Inventory step. After BI-077 every configuration seals `/7` and this change removes `bench-intake-input/6`, so every batch shows Processing › Match, which "Processing › Match" specifies.

**Migration**: None. The development databases hold no `/6` batch after BI-077's wipe; an old `/processing/inventory` link falls under the batch's default step as any unknown step does.

### Requirement: Inventory session drawer

**Reason**: It is the session drawer of the Inventory step page, removed above. No `/7` pipeline queues an Inventory session.

**Migration**: None.
