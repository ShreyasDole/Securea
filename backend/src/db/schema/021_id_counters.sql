-- Last id handed out per kind of record (account, permission, goal, risk assessment, preference).
-- Ids are reserved from here under a lock when a Twin draft is activated, so two activations can never be given the same id.
-- The reference tables in `public` are rebuilt from CSV by load.ts; this counter lives in `app`, so it survives a reload and
-- the allocator always starts after whichever is higher: the counter or the largest id already in the table.
CREATE TABLE IF NOT EXISTS app.id_counters (
  name text PRIMARY KEY,
  last_value bigint NOT NULL
);
