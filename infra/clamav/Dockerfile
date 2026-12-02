# check=error=true
# Our ClamAV image (PT-10a8, ADR-0218): the official image at CI's pin,
# with our clamd.conf, run as the image's own clamav user through its
# unprivileged entrypoint. Nothing is installed or changed. From the
# repository root:
#   docker buildx build --platform linux/amd64 -f infra/clamav/Dockerfile .
FROM clamav/clamav:1.5.5@sha256:64e30c0bf976198024deb3dc6d5cfe2485fb969c0f73549ba0fdb364b9469614
COPY infra/clamav/clamd.conf /etc/clamav/clamd.conf
# No signature download (V32); clamd's socket awaited at most 180 s (V31).
ENV CLAMAV_NO_FRESHCLAMD=true CLAMAV_NO_MILTERD=true CLAMD_STARTUP_TIMEOUT=180
# The image's clamav user and group, read on the digest.
USER 100:101
ENTRYPOINT ["/init-unprivileged"]
