-- A lot's stock details are operator selections with history, like its quantity. Condition,
-- notes, price and the approximate mark belong to one lot; only the currency is batch-wide.
ALTER TABLE capture_selection DROP CONSTRAINT capture_selection_field_check;
ALTER TABLE capture_selection ADD CONSTRAINT capture_selection_field_check CHECK(field IN (
  'quantity','location','choice',
  'stock_batch','stock_tags','stock_packaging','stock_condition','stock_notes','stock_price',
  'stock_approximate','stock_currency'
));
ALTER TABLE capture_selection ADD CONSTRAINT capture_selection_stock_subject_check CHECK(
  (field<>'stock_currency' OR subject_id IS NULL)
  AND (field NOT IN ('stock_condition','stock_notes','stock_price','stock_approximate') OR subject_id IS NOT NULL)
);
