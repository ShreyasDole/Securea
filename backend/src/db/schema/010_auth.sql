-- PF-04: real sign-in. Password hashes (scrypt, per-user salt) with lockout, and logins for clients (CLIENT role),
-- each tied to exactly one investor.
CREATE TABLE IF NOT EXISTS app.user_credentials (
  user_id         text PRIMARY KEY,
  password_hash   text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_login_at   timestamptz,
  failed_attempts integer NOT NULL DEFAULT 0,
  locked_until    timestamptz
);

CREATE TABLE IF NOT EXISTS app.client_logins (
  user_id     text PRIMARY KEY,
  investor_id text NOT NULL,
  email       text UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS client_logins_investor_idx ON app.client_logins (investor_id);
