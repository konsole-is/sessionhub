#!/usr/bin/env bash
# Puts the English punctuation model of sherpa-onnx in apps/desktop/resources/punctuation, for
# the app to ship. It downloads the official archive of the sherpa-onnx release and checks its
# SHA-256 sum. When the files are there with the right sums, it does nothing.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
dest="$root/apps/desktop/resources/punctuation"
name="sherpa-onnx-online-punct-en-2024-08-06"
url="https://github.com/k2-fsa/sherpa-onnx/releases/download/punctuation-models/$name.tar.bz2"
archive_sum="9f5e5a72c7d2829635bd074fce92b6bbd5b78da8a52e7ad8ed1be933f366b99d"
model_sum="9d611f445fe4a46186080fe161be6059d87d72eb88d3a8cb00c1a06e83a6067e"
vocab_sum="e118b7ad88c54db562517df49e1cffd4836d166c34fb190fd311d7f34eb238f5"

sha256() {
  if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d' ' -f1
  else shasum -a 256 "$1" | cut -d' ' -f1
  fi
}

if [[ -f "$dest/model.int8.onnx" && -f "$dest/bpe.vocab" ]] \
  && [[ "$(sha256 "$dest/model.int8.onnx")" == "$model_sum" ]] \
  && [[ "$(sha256 "$dest/bpe.vocab")" == "$vocab_sum" ]]; then
  exit 0
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
echo "Downloading the punctuation model ($name)"
curl --fail --silent --show-error --location --output "$work/model.tar.bz2" "$url"
if [[ "$(sha256 "$work/model.tar.bz2")" != "$archive_sum" ]]; then
  echo "The punctuation model archive has the wrong SHA-256 sum." >&2
  exit 1
fi
tar -xjf "$work/model.tar.bz2" -C "$work" "./$name/model.int8.onnx" "./$name/bpe.vocab"
mkdir -p "$dest"
mv "$work/$name/model.int8.onnx" "$work/$name/bpe.vocab" "$dest/"
