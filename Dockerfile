# Group Income server (https://github.com/okTurtles/group-income), for linux/amd64 and
# linux/arm64.
#
# The image holds a pinned chel (the Chelonia server, https://github.com/okTurtles/chel) and a
# pinned Group Income release, and runs `chel serve` on port 8000. The container downloads and
# builds nothing when it starts.
#
# The only state is the volume /home/unpriv/gi/data. It holds chel.toml (the settings) and the
# database. chel runs as the user unpriv (UID 1000) in /home/unpriv/gi and can write only to
# data/. A host dir mounted there must belong to UID 1000.
#
# First-time setup, here with the named volume gi-data:
#   1. Make chel.toml, with a new server_id. `chel init` writes to its working dir, so run it
#      in data/:
#        docker run --rm -v gi-data:/home/unpriv/gi/data -w /home/unpriv/gi/data <image> chel init
#   2. Edit it:
#        docker run --rm -it -v gi-data:/home/unpriv/gi/data <image> nano data/chel.toml
#      - Under [database], set backend = "sqlite". The default, "mem", loses all data when
#        chel stops. The database is then data/chelonia.db.
#      - Under [server.vapid], set email: the contact address that chel gives to the push
#        services of the browsers.
#      - Keep host = "0.0.0.0" and port = 8000. Paths in chel.toml are relative to
#        /home/unpriv/gi, so they must start with data/.
#   3. Start it:
#        docker run -d --name groupincome --restart unless-stopped \
#          -v gi-data:/home/unpriv/gi/data -p 127.0.0.1:8000:8000 <image>
#      Use Docker Engine 28.3.3 or newer: older versions let other hosts on the local
#      network connect to ports that are published only to 127.0.0.1.
#
# NODE_ENV=production (the default in this image) turns on chel's sign-up limits per client
# IP. chel takes that IP from the X-Real-IP header and does not check it. So put a reverse
# proxy in front that sets X-Real-IP to the client's address and passes the WebSocket headers
# (Upgrade, Connection), and never publish port 8000 to the internet.
#
# To send mail with `mail` (s-nail, which sends through msmtp), mount an msmtp config at
# /etc/msmtprc. For a log, put `logfile /var/log/msmtp.log` in it: root and unpriv can both
# write that file.

# Using Debian as base instead of alpine because chel needs glibc (because it's Deno-based).
# base and fetch both use this image.
ARG DEBIAN_IMAGE=debian:13.8-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
FROM ${DEBIAN_IMAGE} AS base

ARG DEBIAN_FRONTEND=noninteractive

# Tools to look after the server from a shell in the container: e.g. nano for chel.toml,
# sqlite3 for the database, mail for messages.
# Debian's s-nail package has no `mail` command, and it reads /etc/s-nail.rc, not
# /etc/mail.rc. The mta line makes `mail` send through msmtp. unpriv is in the group mail,
# which can write msmtp's log file.
RUN apt-get update \
  && apt-get -y upgrade \
  && apt-get install -y --no-install-recommends \
    apt-transport-https \
    ca-certificates \
    nano \
    jq \
    sqlite3 \
    coreutils \
    util-linux \
    binutils \
    procps \
    findutils \
    msmtp \
    s-nail \
    locales \
  && rm -rf /var/lib/apt/lists/* \
  && sed -i 's/^# *\(en_US.UTF-8 UTF-8\)/\1/' /etc/locale.gen \
  && locale-gen \
  && ln -s s-nail /usr/bin/mail \
  && echo "set mta=/usr/bin/msmtp" >> /etc/s-nail.rc \
  && touch /var/log/msmtp.log \
  && chgrp mail /var/log/msmtp.log \
  && chmod g+rw /var/log/msmtp.log \
  && useradd --create-home --shell /bin/bash --uid 1000 --groups mail unpriv

ENV LANG=en_US.UTF-8

# Downloads and checks the release files. Only its /out goes into the final image, so curl
# stays out of it. Nothing here runs code for the target platform, so this stage runs on the
# platform of the build machine, with no emulation. TARGETARCH selects the chel binary.
FROM --platform=$BUILDPLATFORM ${DEBIAN_IMAGE} AS fetch

ARG DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl

# The pinned versions. To upgrade, change a version and its sha256 values (they are on each
# GitHub release page), or give them with --build-arg. Use the chel version that the Group
# Income release asks for (@chelonia/cli in its package.json); CMD's --config needs chel 3.5.0
# or newer.
# DEBUG=true installs Group Income's debug build (gi-v<version>.debug.tgz), which
# GI_DEBUG_SHA256 checks.
ARG CHEL_VERSION=3.6.0
ARG CHEL_SHA256_AARCH64=4ecea50dd6502bb4a33977a64e99a060395b6b05f810d98047208adaf908ad62
ARG CHEL_SHA256_X86_64=4e24e96dd992703de515bce588a27181b13a2e476436d2334911cf62541b7c9c
ARG GI_VERSION=2.9.3
ARG GI_SHA256=7c1270bd218c521576fea56917fe886a9ae69918c1e5138b218c386632999301
ARG GI_DEBUG_SHA256=b3827f9049f45d872610cd18a7d737d91d723d1ace4de89b206866d6db3a581c
ARG DEBUG=false

# The release .tgz holds only the built app (dist/). chelonia.json is not in it, so it comes
# from the same git tag, with no sha256 check.
WORKDIR /out/gi
RUN if [ "$DEBUG" = true ]; then \
    tgz="gi-v${GI_VERSION}.debug.tgz" sha256="$GI_DEBUG_SHA256"; \
  else \
    tgz="gi-v${GI_VERSION}.tgz" sha256="$GI_SHA256"; \
  fi \
  && curl -fsSLo /tmp/gi.tgz "https://github.com/okTurtles/group-income/releases/download/v${GI_VERSION}/$tgz" \
  && echo "$sha256  /tmp/gi.tgz" | sha256sum -c - \
  && tar -xzf /tmp/gi.tgz --no-same-owner --exclude=.DS_Store \
  && curl -fsSLo chelonia.json "https://raw.githubusercontent.com/okTurtles/group-income/v${GI_VERSION}/chelonia.json"

# Declared after the steps that do not depend on it, so a multi-platform build runs them once.
ARG TARGETARCH

# chel's Linux release is one binary that needs only glibc. Its tarball holds
# <arch>-unknown-linux-gnu/chel, where arch is x86_64 or aarch64 (Docker calls them amd64 and
# arm64).
RUN case "$TARGETARCH" in \
    amd64) arch=x86_64 sha256="$CHEL_SHA256_X86_64" ;; \
    arm64) arch=aarch64 sha256="$CHEL_SHA256_AARCH64" ;; \
    *) echo "chel has no Linux release for '$TARGETARCH'" >&2; exit 1 ;; \
  esac \
  && tarball="chel-v${CHEL_VERSION}-${arch}-unknown-linux-gnu.tar.gz" \
  && curl -fsSLo "/tmp/$tarball" "https://github.com/okTurtles/chel/releases/download/v${CHEL_VERSION}/$tarball" \
  && echo "$sha256  /tmp/$tarball" | sha256sum -c - \
  && tar -xzf "/tmp/$tarball" -C /out --no-same-owner --strip-components=1 \
    "${arch}-unknown-linux-gnu/chel"

FROM base

# Root owns everything here but data/, so chel can't change the app files.
COPY --from=fetch /out/chel /usr/local/bin/chel
WORKDIR /home/unpriv/gi
COPY --from=fetch /out/gi/ ./
RUN install -d -o unpriv -g unpriv data

ENV NODE_ENV=production
USER unpriv
VOLUME ["/home/unpriv/gi/data"]
EXPOSE 8000

# Group Income's own production command (`grunt serve` in its Gruntfile.js), with
# dist/contracts in place of the git repo's contracts/ (the same files). At each start chel
# deploys the contract manifests in --manifests-dir. The paths in chel.toml stay relative to
# the working dir, not to --config. Command-line args win over chel.toml.
# chel handles SIGTERM itself, so it runs as PID 1 with no entrypoint script.
CMD ["chel", "serve", "--config", "data/chel.toml", "--app-manifest", "chelonia.json", "--manifests-dir", "dist/contracts", "dist"]
