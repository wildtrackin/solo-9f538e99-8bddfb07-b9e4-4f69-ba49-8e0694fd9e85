# syntax=docker/dockerfile:1
#==============================================================================
# Multi-stage image for the 4x4 key-matrix scan bench.
#   stage 1 (synth): run Yosys on rtl/key_scan.v inside the container and
#                    generate the static web/synth_report.json
#   stage 2 (web)  : nginx serves the static scan bench + synthesis report
#==============================================================================

FROM debian:bookworm-slim AS synth
ARG DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y --no-install-recommends yosys python3 ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /build
COPY rtl/ ./rtl/
COPY synth/ ./synth/
COPY scripts/ ./scripts/
RUN mkdir -p synth web \
 && yosys -s synth/synth.ys \
 && python3 -I scripts/check_synth.py synth/key_scan_proc.json \
 && python3 -I scripts/make_report.py synth/key_scan_proc.json \
        synth/key_scan_synth.json synth_report.json

FROM nginx:1.27-alpine AS web
LABEL org.opencontainers.image.title="4x4 diode-less key matrix scan bench"
COPY --from=synth /build/synth_report.json /usr/share/nginx/html/synth_report.json
COPY web/ /usr/share/nginx/html/
RUN printf 'server {\n  listen 80;\n  server_name _;\n  root /usr/share/nginx/html;\n  index index.html;\n  location / { try_files $$uri $$uri/ =404; }\n}\n' \
      > /etc/nginx/conf.d/default.conf
EXPOSE 80
HEALTHCHECK --interval=10s --timeout=3s CMD wget -qO- http://localhost/ >/dev/null || exit 1
