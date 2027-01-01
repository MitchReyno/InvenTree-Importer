# The official qpdf release for the image's platform; Debian's package lacks fixes for known faults.
FROM busybox:1.37.0@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028 AS qpdf-amd64
ADD --checksum=sha256:97a6a97d983827e9e89694b02936c41bd832af0646a7dd0058825cb4f6da4f04 https://github.com/qpdf/qpdf/releases/download/v12.4.4/qpdf-12.4.4-bin-linux-x86_64.zip /qpdf.zip

FROM busybox:1.37.0@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028 AS qpdf-arm64
ADD --checksum=sha256:4c727247c38776f1ba154322542e6c5f6b083a3dbfcbf61863d7fd3b570e328c https://github.com/qpdf/qpdf/releases/download/v12.4.4/qpdf-12.4.4-bin-linux-aarch64.zip /qpdf.zip

FROM qpdf-${TARGETARCH} AS qpdf
RUN mkdir /qpdf && unzip -q /qpdf.zip -d /qpdf

FROM node:24.22.2-bookworm-slim@sha256:c86ecead9e55a5210ac1727de38a4ca840bf03dcaf34dc9749addbf383b1920c
WORKDIR /app
RUN npm install --global pnpm@12.16.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY contracts/package.json contracts/package.json
COPY intake-server/package.json intake-server/package.json
COPY media-decoder/package.json media-decoder/package.json
COPY frontend/package.json frontend/package.json
COPY tooling/openapi-generator/package.json tooling/openapi-generator/package.json
RUN pnpm --filter @invimport/media-decoder --filter @invimport/contracts install --frozen-lockfile --prod
COPY --from=qpdf /qpdf /opt/qpdf
RUN ln -s /opt/qpdf/bin/qpdf /usr/local/bin/qpdf && qpdf --version
COPY contracts/src contracts/src
COPY media-decoder/src media-decoder/src
USER 1000:1000
CMD ["node", "--max-old-space-size=256", "--disallow-code-generation-from-strings", "/app/media-decoder/src/decoder-main.ts"]
