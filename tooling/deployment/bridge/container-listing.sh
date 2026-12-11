# Defines container_listing, which tells a guest container confirmed absent from one Docker
# couldn't list:
#
#   listing=$(container_listing <name>)
#
# It prints the name when the container exists, in any state, and nothing when Docker lists no
# container of that name. A listing that fails, or answers something else, is retried; after the
# last attempt it returns non-zero, so a Docker error is never taken as absence.
#
# Sourced by the bridge scripts; it calls their `guest` function.

container_listing_attempts=3
container_listing_retry_seconds=2

container_listing() {
  local name=$1 attempt listing
  for ((attempt = 1; attempt <= container_listing_attempts; attempt++)); do
    if listing=$(guest sudo docker ps --all --filter "name=^/$name\$" --format '{{.Names}}'); then
      if [[ -z $listing || $listing == "$name" ]]; then
        printf '%s' "$listing"
        return 0
      fi
    fi
    if ((attempt < container_listing_attempts)); then
      sleep "$container_listing_retry_seconds"
    fi
  done
  return 1
}
