#!/bin/bash
# Run once per Mac user. No administrator access or certificate trust changes.
set -euo pipefail
set +x
umask 077

name='TabletControl Local Development'
keychain="$HOME/Library/Keychains/login.keychain-db"
folder="$HOME/Library/Application Support/TabletControl"
pin="$folder/signing-identity"
if [[ ! -f "$keychain" ]]; then
  echo 'Mac 로그인 키체인을 찾을 수 없습니다.' >&2
  exit 1
fi

# A self-signed leaf is usable for local signing without trusting it as a root.
identities() {
  /usr/bin/security find-identity -p codesigning "$keychain" |
    /usr/bin/awk -v label="\"$name\"" 'index($0,label) && !seen[$2]++ {print $2}'
}

identity=$(identities)
if [[ -z "$identity" ]]; then
  if [[ -e "$pin" ]] || /usr/bin/security find-certificate -c "$name" "$keychain" >/dev/null 2>&1; then
    echo '기존 서명 키를 사용할 수 없습니다. 로그인 키체인을 확인하세요.' >&2
    exit 1
  fi
  # Keep the private key in the pipe and shell memory only. Import it as non-exportable.
  pem=$(/usr/bin/openssl req -x509 -newkey rsa:3072 -sha256 -nodes -days 3650 \
    -config /dev/stdin -keyout /dev/stdout -out /dev/stdout <<CONF
[req]
distinguished_name = dn
prompt = no
x509_extensions = signing
[dn]
CN = $name
[signing]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
subjectKeyIdentifier = hash
CONF
  )
  printf '%s\n' "$pem" | /usr/bin/security import /dev/stdin -k "$keychain" -f pemseq -x -T /usr/bin/codesign
  unset pem
  identity=$(identities)
fi

if [[ ! "$identity" =~ ^[A-F0-9]{40}$ ]]; then
  echo 'TabletControl 서명 키를 하나로 확인할 수 없습니다.' >&2
  exit 1
fi
mkdir -p "$folder"
if [[ -e "$pin" ]]; then
  if [[ "$(cat "$pin")" != "$identity" ]]; then
    echo '등록된 서명과 키체인 인증서가 다릅니다. 기존 설정을 유지합니다.' >&2
    exit 1
  fi
else
  (set -C; printf '%s\n' "$identity" > "$pin")
fi
echo '이 Mac에서 TabletControl 전용 로컬 서명을 사용합니다.'
