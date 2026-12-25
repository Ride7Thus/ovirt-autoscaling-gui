#!/usr/bin/env bash
set -euo pipefail

ENGINE_USR="/usr/share/ovirt-engine"
ENGINE_ETC="/etc/ovirt-engine"

PLUGINS_DIR="${ENGINE_USR}/ui-plugins"
CONFIG_DIR="${ENGINE_ETC}/ui-plugins"

DESCRIPTOR_SRC="autoscaling-plugin.json"
RESOURCES_SRC="autoscaling-resources"

# (опционально) пишем config override
WRITE_CONFIG="yes"
API_BASE="/autoscaling-api"
ORDER="50"
ENABLED="true"

usage() {
  cat <<EOF
Usage:
  sudo $0 [--api-base /autoscaling-api] [--order 50] [--disabled] [--no-config] [--uninstall]

Options:
  --api-base PATH   Value for config.apiBaseUrl (default: ${API_BASE})
  --order N         Plugin load order (default: ${ORDER})
  --disabled        Write config with enabled=false
  --no-config       Do not write /etc/ovirt-engine/ui-plugins/*-config.json
  --uninstall       Remove plugin files and config
EOF
}

UNINSTALL="no"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --api-base) API_BASE="${2:-}"; shift 2;;
    --order) ORDER="${2:-}"; shift 2;;
    --disabled) ENABLED="false"; shift;;
    --no-config) WRITE_CONFIG="no"; shift;;
    --uninstall) UNINSTALL="yes"; shift;;
    -h|--help) usage; exit 0;;
    *) echo "Unknown arg: $1"; usage; exit 1;;
  esac
done

if [[ ! -f "${DESCRIPTOR_SRC}" ]]; then
  echo "Descriptor not found: ${DESCRIPTOR_SRC}"
  exit 1
fi

if [[ ! -d "${RESOURCES_SRC}" ]]; then
  echo "Resources dir not found: ${RESOURCES_SRC}"
  exit 1
fi

# Extract name + resourcePath from descriptor (simple grep/sed; expects standard JSON style)
PLUGIN_NAME="$(grep -E '^\s*"name"\s*:\s*"' "${DESCRIPTOR_SRC}" | head -n1 | sed -E 's/.*"name"\s*:\s*"([^"]+)".*/\1/')"
RESOURCE_PATH="$(grep -E '^\s*"resourcePath"\s*:\s*"' "${DESCRIPTOR_SRC}" | head -n1 | sed -E 's/.*"resourcePath"\s*:\s*"([^"]+)".*/\1/')"

if [[ -z "${PLUGIN_NAME}" || -z "${RESOURCE_PATH}" ]]; then
  echo "Failed to parse name/resourcePath from ${DESCRIPTOR_SRC}"
  echo "Make sure descriptor contains \"name\" and \"resourcePath\" on their own lines."
  exit 1
fi

DESCRIPTOR_DST="${PLUGINS_DIR}/${DESCRIPTOR_SRC}"
RESOURCES_DST="${PLUGINS_DIR}/${RESOURCE_PATH}"
CONFIG_DST="${CONFIG_DIR}/autoscaling-plugin-config.json"

if [[ "${UNINSTALL}" == "yes" ]]; then
  echo "Uninstalling plugin '${PLUGIN_NAME}'..."
  rm -f "${DESCRIPTOR_DST}" || true
  rm -rf "${RESOURCES_DST}" || true
  rm -f "${CONFIG_DST}" || true
  echo "Done. Reopen WebAdmin / hard refresh."
  exit 0
fi

echo "Installing plugin '${PLUGIN_NAME}'..."
install -d "${PLUGINS_DIR}"
install -m 0644 "${DESCRIPTOR_SRC}" "${DESCRIPTOR_DST}"

# Copy resources to $ENGINE_USR/ui-plugins/<resourcePath>
# Use rsync if available, fallback to cp -a
install -d "${RESOURCES_DST}"
if command -v rsync >/dev/null 2>&1; then
  rsync -a --delete "${RESOURCES_SRC}/" "${RESOURCES_DST}/"
else
  rm -rf "${RESOURCES_DST:?}/"* || true
  cp -a "${RESOURCES_SRC}/." "${RESOURCES_DST}/"
fi

if [[ "${WRITE_CONFIG}" == "yes" ]]; then
  echo "Writing config override to ${CONFIG_DST} ..."
  install -d "${CONFIG_DIR}"
  cat > "${CONFIG_DST}" <<JSON
{
  "enabled": ${ENABLED},
  "order": ${ORDER},
  "config": {
    "apiBaseUrl": "$(printf '%s' "${API_BASE}" | sed 's/"/\\"/g')"
  }
}
JSON
fi

echo
echo "Installed:"
echo "  Descriptor: ${DESCRIPTOR_DST}"
echo "  Resources : ${RESOURCES_DST}"
[[ "${WRITE_CONFIG}" == "yes" ]] && echo "  Config    : ${CONFIG_DST}"
echo
echo "Next:"
echo "  - Open WebAdmin and do Ctrl+F5 (hard refresh) or logout/login."
echo "  - Optional quick check: https://<engine>/ovirt-engine/webadmin/plugin/${PLUGIN_NAME}/plugin.html"
