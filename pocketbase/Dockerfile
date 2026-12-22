# syntax=docker/dockerfile:1
# PocketBase, from the official release binary (PocketBase publishes no image).

FROM alpine:3

# Bump to upgrade PocketBase: https://ganigeorgiev.com/pocketbase/pocketbase/releases
ARG PB_VERSION=0.43.3
# Set by BuildKit: amd64 or arm64
ARG TARGETARCH

# ca-certificates: outgoing TLS (SMTP, S3 file storage, backups)
RUN apk add --no-cache ca-certificates unzip wget

ADD https://ganigeorgiev.com/meta/pocketbase/pocketbase/download/v${PB_VERSION}/pocketbase_${PB_VERSION}_linux_${TARGETARCH}.zip /tmp/pb.zip
RUN unzip /tmp/pb.zip pocketbase -d /pb/ && rm /tmp/pb.zip

COPY entrypoint.sh /pb/entrypoint.sh
RUN chmod +x /pb/entrypoint.sh

# Everything PocketBase keeps (database and files) is here: mount a volume
VOLUME /pb/pb_data
EXPOSE 8090

HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=5 \
  CMD wget -qO- http://127.0.0.1:8090/api/health || exit 1

ENTRYPOINT ["/pb/entrypoint.sh"]
