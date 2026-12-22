# syntax=docker/dockerfile:1
# PocketBase, from the official release binary (PocketBase publishes no image).

FROM alpine:3

# Bump to upgrade PocketBase: https://ganigeorgiev.com/pocketbase/pocketbase/releases
# The checksums are in the release's checksums.txt (the linux_amd64 and linux_arm64 zips)
ARG PB_VERSION=0.43.3
ARG PB_SHA256_AMD64=9e34bd66faa6fbb972d17964f980a47947c1f1e8175edaecc9ad02845f07f607
ARG PB_SHA256_ARM64=003b7f6a7046bd6643df71cb9f467e452b64c0a57294ba84f71966e409a7e366
# Set by BuildKit: amd64 or arm64
ARG TARGETARCH

# ca-certificates: outgoing TLS (SMTP, S3 file storage, backups)
RUN apk add --no-cache ca-certificates unzip wget

ADD https://ganigeorgiev.com/meta/pocketbase/pocketbase/download/v${PB_VERSION}/pocketbase_${PB_VERSION}_linux_${TARGETARCH}.zip /tmp/pb.zip
RUN case "$TARGETARCH" in \
      amd64) sum="$PB_SHA256_AMD64" ;; \
      arm64) sum="$PB_SHA256_ARM64" ;; \
      *) echo "No checksum for $TARGETARCH" >&2; exit 1 ;; \
    esac \
 && echo "$sum  /tmp/pb.zip" | sha256sum -c -
RUN unzip /tmp/pb.zip pocketbase -d /pb/ && rm /tmp/pb.zip

COPY entrypoint.sh /pb/entrypoint.sh
RUN chmod +x /pb/entrypoint.sh

# Everything PocketBase keeps (database and files) is here: mount a volume
VOLUME /pb/pb_data
EXPOSE 8090

HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=5 \
  CMD wget -qO- http://127.0.0.1:8090/api/health || exit 1

ENTRYPOINT ["/pb/entrypoint.sh"]
