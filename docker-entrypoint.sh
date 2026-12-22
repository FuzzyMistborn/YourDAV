#!/bin/sh
# Started as root only to hand the data volume to the unprivileged user (volumes
# written by earlier, root-running images are root-owned), then drops to it.
set -e
if [ "$(id -u)" = 0 ]; then
  chown -R node:node /app/data || echo 'warning: could not change ownership of /app/data' >&2
  if ! setpriv --reuid=node --regid=node --init-groups true; then
    echo 'error: cannot switch to the "node" user. With capabilities dropped, either add back' >&2
    echo 'SETUID and SETGID (plus CHOWN for an old volume), or run the container as "user: node".' >&2
    exit 1
  fi
  exec setpriv --reuid=node --regid=node --init-groups "$@"
fi
exec "$@"
