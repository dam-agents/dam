#!/usr/bin/env bash
# Packs one of Sentry's images: the package with one of its extras, installed
# for Linux of the host's arch from uv.lock, as a layer on the root config's
# Python base, through image:pack. Sourced by the package's oci tasks, from
# the package directory; they set the variables below and call sentry_pack.
#
#   EXTRA      the extra the image installs: onboarder or data-check
#   TAR, TAG   the image tar to write and the tag it carries
#   MODULE     the module the image runs (python -m MODULE)
#   WEIGHTS    data-check only: the classifier's weights directory
#
# Every requirement but sentry and this package comes as a wheel from the
# lock, with its hash: no sdist is built on the host for Linux. torch comes
# from the CPU-only index, as the lock names it. sentry and this package are
# pure Python and are built from their source here. The tree is compiled to
# bytecode with the base's Python version, so a start reads no source twice.
set -euo pipefail

sentry_pack() {
  local base py arch platform root work src
  base="$(mise config get -f "$MISE_CONFIG_ROOT/../../.mise/config.toml" vars.base_image_python)"
  py=3.12
  arch="$(uname -m | sed 's/arm64/aarch64/')"
  platform="$arch-manylinux_2_28"
  root="$(mktemp -d)" work="$(mktemp -d)"
  trap 'rm -rf "$root" "$work"' RETURN
  local site="$root/opt/sentry/site-packages"
  mkdir -p "$site"

  uv export --frozen --no-dev --extra "$EXTRA" --no-emit-project --no-emit-package sentry \
    --format requirements-txt -o "$work/requirements.txt" >/dev/null
  uv pip install --quiet --target "$site" --python-version "$py" --python-platform "$platform" \
    --only-binary :all: --no-deps --require-hashes -r "$work/requirements.txt" \
    --index-url https://pypi.org/simple --extra-index-url https://download.pytorch.org/whl/cpu \
    --index-strategy unsafe-best-match
  # sentry's source, as the lock names it: the public repository's git URL at
  # the pinned commit, which needs no checkout beside this one and no token.
  src="$(uv export --frozen --no-dev --no-hashes --no-annotate --no-header --no-emit-project \
    | grep -Ev '^[A-Za-z0-9_.-]+==' | grep -v '^ ' | head -1)"
  uv pip install --quiet --target "$site" --python-version "$py" --python-platform "$platform" --no-deps \
    "$src" .
  # Console scripts name the host's interpreter, and the images run modules.
  rm -rf "$site/bin"
  find "$site" -name '__pycache__' -type d -prune -exec rm -rf {} +
  uv run --no-project --python "$py" python -m compileall -q -j 0 --invalidation-mode unchecked-hash "$site"

  local env=(--env PYTHONPATH=/opt/sentry/site-packages --env PYTHONDONTWRITEBYTECODE=1 --env PYTHONUNBUFFERED=1)
  local layers=()
  if [ "$EXTRA" = data-check ]; then
    # The base tokenizer the model was trained on, fetched here into the
    # image's Hugging Face cache, so a start makes no call to the Hub.
    HF_HOME="$root/opt/sentry/hf-cache" uv run --frozen --all-extras --group dev python -c \
      'from transformers import AutoTokenizer; from sentry.classification.model import BASE_TOKENIZER; AutoTokenizer.from_pretrained(BASE_TOKENIZER)'
    rm -rf "$root/opt/sentry/hf-cache/xet"
    mkdir -p "$work/model"
    cp "$WEIGHTS/config.json" "$WEIGHTS/model.safetensors" "$work/model/"
    layers=(--layer "0:0=/opt/sentry/model=$work/model")
    env+=(--env HF_HOME=/opt/sentry/hf-cache --env HF_HUB_OFFLINE=1 --env TRANSFORMERS_OFFLINE=1
      --env CLASSIFICATION_MODEL_DIR=/opt/sentry/model)
  fi
  mkdir -p "$(dirname "$TAR")"
  "$MISE_CONFIG_ROOT/../../.mise/tasks/image/pack" "$base" "$root" "$TAR" "$TAG" \
    --umask 022 "${env[@]}" "${layers[@]}" --entrypoint "python$py,-m,$MODULE"
}
