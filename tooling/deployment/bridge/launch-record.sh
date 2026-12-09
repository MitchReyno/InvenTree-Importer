# Defines launch_record, which writes one `guest_launch` JSON line to standard error for a
# container about to start:
#
#   launch_record <run-id> <role> <name> <image> <docker arguments, from `run`>...
#
# Sourced by the provider scripts; relay.mjs puts it in front of tool-turn.sh. It uses shell
# built-ins only, so a launch starts no extra process, and never writes to standard output,
# which carries a turn's TLS stream. Control characters other than newline, tab and carriage
# return are not escaped: no launch argument carries one.

launch_newline='
'
launch_tab=$(printf '\t')
launch_return=$(printf '\r')

# Sets launch_replaced to $1 with every $2 replaced by $3.
launch_replace() {
  launch_rest=$1
  launch_replaced=
  while :; do
    case $launch_rest in
      *"$2"*)
        launch_replaced=$launch_replaced${launch_rest%%"$2"*}$3
        launch_rest=${launch_rest#*"$2"}
        ;;
      *)
        launch_replaced=$launch_replaced$launch_rest
        return 0
        ;;
    esac
  done
}

# Sets launch_json to $1 as a JSON string, quotes included.
launch_string() {
  launch_replace "$1" '\' '\\'
  launch_replace "$launch_replaced" '"' '\"'
  launch_replace "$launch_replaced" "$launch_newline" '\n'
  launch_replace "$launch_replaced" "$launch_tab" '\t'
  launch_replace "$launch_replaced" "$launch_return" '\r'
  launch_json=\"$launch_replaced\"
}

launch_record() {
  launch_string "$1"
  launch_fields="\"run_id\":$launch_json"
  launch_string "$2"
  launch_fields="$launch_fields,\"role\":$launch_json"
  launch_string "$3"
  launch_fields="$launch_fields,\"name\":$launch_json"
  launch_string "$4"
  launch_fields="$launch_fields,\"image\":$launch_json"
  shift 4
  launch_args=
  for launch_arg in "$@"; do
    launch_string "$launch_arg"
    launch_args=$launch_args${launch_args:+,}$launch_json
  done
  printf '{"event":"guest_launch",%s,"args":[%s]}\n' "$launch_fields" "$launch_args" >&2
}
