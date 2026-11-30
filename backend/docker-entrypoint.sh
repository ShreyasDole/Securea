#!/bin/sh
set -e
# Apply migrations and load the dataset on first run, then start whatever command was given.
node_modules/.bin/tsx src/db/bootstrap.ts
exec "$@"
