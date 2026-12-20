#!/usr/bin/env bash
set -euo pipefail

# Optional launcher: bash blockchain/besu/scripts/up-git-bash.sh
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

case "$(uname -s)" in
  MINGW*|MSYS*)
    docker() {
      if [[ "${1:-}" != "run" ]]; then
        command docker "$@"
        return
      fi

      local args=(run)
      local volume host_path container_path
      shift
      while (( $# )); do
        case "$1" in
          --user)
            # Windows UID/GID values do not identify the container user.
            shift 2
            ;;
          -v)
            volume="$2"
            host_path="${volume%:*}"
            container_path="${volume##*:}"
            args+=(--mount "type=bind,source=$(cygpath -m "$host_path"),target=${container_path}")
            shift 2
            ;;
          *)
            args+=("$1")
            shift
            ;;
        esac
      done
      MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' command docker "${args[@]}"
    }
    export -f docker
    ;;
esac

bash "${SCRIPT_DIR}/up.sh" "$@"
