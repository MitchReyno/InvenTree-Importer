## MODIFIED Requirements

### Requirement: Media full-resolution crop source

Documentary crops and observation crops SHALL be cut only from the retained original or the full-resolution page decoded from it, and never from a rendition. Recipe and region coordinates SHALL continue to refer to the full-resolution, orientation-normalized page dimensions.

#### Scenario: Crop after renditions exist

- **GIVEN** a decoded photo whose page has renditions
- **WHEN** a documentary crop is derived or an observation region is cropped
- **THEN** the output pixels come from the full-resolution source at the requested coordinates: a full-size, unrotated observation crop has exactly the region's dimensions, a documentary crop has the output dimensions its recipe states, and a sized crop is that full-resolution cut downscaled.

#### Scenario: Coordinates unchanged

- **GIVEN** an observation region recorded against a page's full dimensions before this change
- **WHEN** its crop is requested after the page gains renditions
- **THEN** the crop is produced without `region_preview_mismatch`.
