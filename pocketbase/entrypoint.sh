#!/bin/sh
set -e

# Create (or update the password of) the superuser the app signs in as, so a
# fresh volume works without opening the dashboard first.
if [ -n "$PB_SUPERUSER_EMAIL" ] && [ -n "$PB_SUPERUSER_PASSWORD" ]; then
  /pb/pocketbase superuser upsert "$PB_SUPERUSER_EMAIL" "$PB_SUPERUSER_PASSWORD" --dir=/pb/pb_data
fi

exec /pb/pocketbase serve --http=0.0.0.0:8090 --dir=/pb/pb_data "$@"
