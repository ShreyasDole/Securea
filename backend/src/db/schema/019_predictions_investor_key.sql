-- Predictions are per investor: the natural key now includes investor_id so a PRODUCT_PROPENSITY row can use the plain
-- product category as subject_id (what the NBA engine reads) without colliding across clients.
DROP INDEX IF EXISTS app.predictions_natural_uq;
CREATE UNIQUE INDEX IF NOT EXISTS predictions_natural_uq ON app.predictions (investor_id, target, subject_type, subject_id, as_of, model_id, version);
