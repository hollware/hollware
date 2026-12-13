#!/usr/bin/env bash
set -euo pipefail

sha="${CHECKED_SHA:?CHECKED_SHA is required}"
ref="${REF:-}"
header='hollware-local-checks v1'
namespace='hollware-local-checks'
signers='.github/allowed_signers'
required=(
  "node scripts/commit-subjects.ts"
  "EVENT_NAME=local bash .github/scripts/changeset-check.sh"
  "pnpm --filter './packages/*' audit --prod --audit-level=high"
  "node scripts/api-check.ts --against-promise"
  "vp run check:push"
  "vp run test:conformance"
  "vp run test:acceptance"
  "vp run e2e:admin"
  "node scripts/e2e-install.ts --pm npm"
  "node scripts/e2e-install.ts --pm pnpm"
  "vp run e2e:upgrade -- --from 0.3.0"
  "vp run e2e:upgrade -- --from 0.11.0"
)

fail() {
  echo "::error::$*" >&2
  exit 1
}

tree="$(git rev-parse --verify --quiet "${sha}^{tree}")" || fail "The commit ${sha} is not in this clone."
work="$(mktemp -d "$(git rev-parse --absolute-git-dir)/local-checks.XXXXXX")"
trap 'rm -rf "$work"' EXIT
attestation="$work/attestation"
signature="$work/signature"
principal="$(awk '{ print $1; exit }' "$signers")"

field() {
  awk -v key="$1" '$1 == key { $1 = ""; sub(/^ /, ""); print; exit }' "$attestation"
}

reason=''
candidates=0
while read -r blob _; do
  git cat-file blob "$blob" >"$work/note"
  awk '/^-----BEGIN SSH SIGNATURE-----$/ { exit } { print }' "$work/note" >"$attestation"
  [[ "$(field tree)" == "$tree" ]] || continue
  candidates=$((candidates + 1))
  awk '/^-----BEGIN SSH SIGNATURE-----$/ { found = 1 } found { print }' "$work/note" >"$signature"
  if ! ssh-keygen -q -Y verify -f "$signers" -I "$principal" -n "$namespace" -s "$signature" <"$attestation" >/dev/null 2>&1; then
    reason="its signature is not one of a key of ${signers} for ${namespace}"
  elif [[ "$(head -n 1 "$attestation")" != "$header" ]]; then
    reason="it does not start with ${header}"
  elif ! diff <(sed -n 's/^check //p' "$attestation") <(printf '%s\n' "${required[@]}") >"$work/diff"; then
    reason="its checks are not those of check:local: $(tr '\n' ' ' <"$work/diff")"
  else
    echo "The tree ${tree} of ${sha} passed vp run check:local on $(field commit), $(field date), Node.js $(field node), pnpm $(field pnpm)."
    exit 0
  fi
done < <(git notes --ref=local-checks list 2>/dev/null)

if ((candidates > 0)); then
  fail "The attestation of the tree ${tree} of ${sha} does not hold: ${reason}. Run node scripts/pre-push.ts --attest origin on a checkout of ${sha}."
fi
if [[ "$ref" == refs/heads/main ]]; then
  fail "No signed attestation holds the tree ${tree} of ${sha}: a pull request merged before it was up to date with main gives main a tree no one checked. Check out main and run node scripts/pre-push.ts --attest origin, then run this job again."
fi
fail "No signed attestation holds the tree ${tree} of ${sha}. Run node scripts/pre-push.ts --attest origin on a checkout of ${sha}, then run this job again."
