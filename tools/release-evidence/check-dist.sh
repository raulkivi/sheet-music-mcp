#!/usr/bin/env bash
# check-dist.sh DIR PACKAGE VERSION, with SUMS in the environment.
#
# Used by publish.yml after it downloads the built distributions. Passes only when DIR holds
# exactly the wheel and the sdist of PACKAGE VERSION, and both match the checksums the build job
# recorded as a job output (SUMS: `sha256sum` lines, base64 on one line). Jobs that run later
# cannot change a job output, so a file swapped or added after the build is refused.
#
# Shell and coreutils only: the publishing job runs this, and must not install anything.
set -euo pipefail

dir=$1
package=$2
version=$3

fail() {
  echo "::error title=Distributions are not the built files::$1"
  exit 1
}

stem="${package//-/_}-${version}"
expected=$(printf '%s\n' "$stem-py3-none-any.whl" "$stem.tar.gz")

found=$(cd "$dir" && LC_ALL=C ls -A)
[ "$found" = "$expected" ] || fail "$dir must hold exactly $(echo $expected), found: $(echo $found)"

[ -n "${SUMS:-}" ] || fail "the build job recorded no checksums"
sums=$(printf '%s' "$SUMS" | base64 -d 2>/dev/null) || fail "the recorded checksums cannot be read"
# Each line is "<sha256>  <name>"; the names must be the two files, no more and no fewer.
named=$(printf '%s\n' "$sums" | sed -E 's/^[0-9a-f]{64}  //')
[ "$named" = "$expected" ] || fail "the recorded checksums do not cover exactly $(echo $expected)"

cd "$dir"
printf '%s\n' "$sums" | sha256sum --strict --check - || fail "a file changed after it was built"
