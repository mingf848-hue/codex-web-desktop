FROM debian:bookworm-slim
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    ca-certificates python3 firefox-esr tigervnc-standalone-server matchbox-window-manager \
    fonts-liberation fonts-noto-cjk xkb-data x11-xkb-utils xauth \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /run/codex-browser && chown 1000:1000 /run/codex-browser \
    && useradd -u 1000 -M -d /tmp/browser browser
COPY browser.py /opt/browser.py
USER 1000:1000
ENV HOME=/tmp/browser
ENTRYPOINT ["/usr/bin/python3","-I","/opt/browser.py"]
