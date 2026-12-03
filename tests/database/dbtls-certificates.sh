#!/usr/bin/env bash
# Makes the throwaway certificates of the database job's TLS measurement (ADR-0226) in the folder it is given, which
# must not exist yet. Nothing here names a real host or holds a key of a real system: two CAs made now, of which only
# the test CA signs, and two server certificates from it, one naming `localhost` and 127.0.0.1, one naming no host at
# all. The CAs' keys are deleted once the servers' certificates are signed; the servers' keys stay, mode 0600.
# No validity is written: OpenSSL's own default, 30 days, outlasts the job.
set -euo pipefail

dir="$1"
mkdir -m 0755 "$dir"
cd "$dir"
umask 077

ca() {
  openssl req -x509 -new -noenc -newkey rsa:2048 -keyout "$1.key" -subj "/CN=$2" \
    -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" -out "$1.pem"
  chmod 0644 "$1.pem"
}

server() {
  openssl req -new -noenc -newkey rsa:2048 -keyout "$1.key" -subj "/CN=$2" -out "$1.csr"
  printf '%s\n' "basicConstraints=critical,CA:FALSE" "keyUsage=critical,digitalSignature,keyEncipherment" \
    "extendedKeyUsage=serverAuth" "$3" > "$1.ext"
  openssl x509 -req -in "$1.csr" -CA ca.pem -CAkey ca.key -set_serial "0x$(openssl rand -hex 16)" \
    -extfile "$1.ext" -out "$1.pem"
  chmod 0644 "$1.pem"
  rm "$1.csr" "$1.ext"
}

ca ca "dbtls test CA"
ca other-ca "dbtls unrelated CA"
server named "dbtls named server" "subjectAltName=DNS:localhost,IP:127.0.0.1"
# No subjectAltName: like a certificate that names no host for the address a client dials.
server nameless "dbtls nameless server" ""
rm ca.key other-ca.key

# The servers' own file: their socket for the image's start, and TLS alone over TCP, with no password to keep.
printf '%s\n' "local all all trust" "hostssl all all all trust" > pg_hba.conf
chmod 0644 pg_hba.conf
