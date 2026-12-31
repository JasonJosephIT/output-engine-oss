# The cloud job room image oe-room (#39): Ubuntu 24.04 + Node 24 +
# cloudroom-core in container mode + Claude Code + a build-only Blender with MPFB + static ffmpeg + the
# output-engine plugin, and the engine's render.js and gpu.js with what they import, so a render job's
# room (room/render-job.mjs) builds its scenes and starts GPU render pods with OE_RUNPOD_API_KEY. Built from the repo root: docker build -f room/Dockerfile .
# Pinned, every download sha256-checked (bump a version and its sum together):
#   ubuntu:24.04 and Blender 5.2.2 as render/Dockerfile; Node from nodejs.org/dist/v24.22.0/SHASUMS256.txt;
#   cloudroom-core from its core-v0.1.57 GitHub release asset digest; Claude Code from
#   downloads.claude.ai/claude-code-releases/2.1.292/manifest.json (linux-x64); ffmpeg by image digest;
#   MPFB 2.0.17 and its CC0 assets by the sums in scene-blocking's previs.mjs (its setup checks them);
#   sculta-3d 0.4.6 from registry.npmjs.org/sculta-3d/-/sculta-3d-0.4.6.tgz.
# Runpod injects runpodctl at /usr/bin/runpodctl. No keys in here: they come as Runpod secrets at boot.
FROM mwader/static-ffmpeg:9.0.2-1@sha256:f5d100184884eb3e82b0eb14bb5ebf98da99826ac824989720297fb9ef21c822 AS ffmpeg

FROM ubuntu:24.04@sha256:534baea6a22c03a63003dbc8dbe78fe34bc0d7e595d9a9dc9834884ff530eb55
ARG NODE=24.22.0
ARG NODE_SHA256=cc2f601cee82d9a5a233302fe307abc600727035fd7d2c3a3571755989e95008
ARG CORE=0.1.57
ARG CORE_SHA256=e8e16970fbd1c73f12d87bfde384e3b9c708aa6f610c71b80b3e3172108f4753
ARG CLAUDE=2.1.292
ARG CLAUDE_SHA256=a967e7b1d8b4e47ee421d5433027880347952b0c0857abf880e2c942a4ec93b3
ARG BLENDER=5.2.2
ARG BLENDER_SHA256=84098912789dc450e95697c4184fb8a90acbe5111c2ba4aede3fecb57806a168
ARG SCULTA=0.4.6
ARG SCULTA_SHA256=b9b839d7802572881ad0e5f0371e60c4f2e6b358c25f07c55e58190100a53420
# Blender is build-only (the room never renders): only the strips known to be safe, its locale
# and static libpython; no GPU kernels or runtime libs (render/Dockerfile: stripping those breaks it).
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl xz-utils unzip git python3 openssl \
      libx11-6 libxi6 libxxf86vm1 libxfixes3 libxrender1 libxext6 libxkbcommon0 libsm6 libice6 libgl1 libegl1 \
 && curl -fsSL -o /tmp/node.tar.xz "https://nodejs.org/dist/v${NODE}/node-v${NODE}-linux-x64.tar.xz" \
 && echo "${NODE_SHA256}  /tmp/node.tar.xz" | sha256sum -c - \
 && tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1 --no-same-owner \
 && curl -fsSL -o /tmp/core.tar.gz "https://github.com/davidondrej/cloudroom-core/releases/download/core-v${CORE}/cloudroom-core-${CORE}-linux-x86_64.tar.gz" \
 && echo "${CORE_SHA256}  /tmp/core.tar.gz" | sha256sum -c - \
 && mkdir /tmp/core && tar -xzf /tmp/core.tar.gz -C /tmp/core --no-same-owner \
 && install -D -m 755 /tmp/core/cloudroom /usr/local/lib/cloudroom/cloudroom \
 && install -m 755 /tmp/core/install/sandbox-start.sh /usr/local/lib/cloudroom/sandbox-start.sh \
 && ln -s /usr/local/lib/cloudroom/cloudroom /usr/local/bin/room-cli \
 && curl -fsSL -o /usr/local/bin/claude "https://downloads.claude.ai/claude-code-releases/${CLAUDE}/linux-x64/claude" \
 && echo "${CLAUDE_SHA256}  /usr/local/bin/claude" | sha256sum -c - && chmod 755 /usr/local/bin/claude \
 && curl -fsSL -o /tmp/blender.tar.xz "https://download.blender.org/release/Blender${BLENDER%.*}/blender-${BLENDER}-linux-x64.tar.xz" \
 && echo "${BLENDER_SHA256}  /tmp/blender.tar.xz" | sha256sum -c - \
 && tar -xJf /tmp/blender.tar.xz -C /opt && mv "/opt/blender-${BLENDER}-linux-x64" /opt/blender \
 && ln -s /opt/blender/blender /usr/local/bin/blender \
 && rm -rf /opt/blender/*/datafiles/locale && find /opt/blender -name 'libpython*.a' -delete \
 && (ldd /opt/blender/blender | grep 'not found' || echo 'ldd: all libs found') \
 && curl -fsSL -o /tmp/sculta.tgz "https://registry.npmjs.org/sculta-3d/-/sculta-3d-${SCULTA}.tgz" \
 && echo "${SCULTA_SHA256}  /tmp/sculta.tgz" | sha256sum -c - \
 && npm install -g --no-audit --no-fund /tmp/sculta.tgz \
 && apt-get purge -y xz-utils && apt-get autoremove -y && rm -rf /var/lib/apt/lists/* /tmp/*
COPY --from=ffmpeg /ffmpeg /ffprobe /usr/local/bin/

# Core's two accounts, as container mode wants them: Core runs as the agent, so cloudroom is its alias
# (cloudroom docs/storage.md "Containers"). Core refuses a disk policy the agent could replace ("disk policy must be
# protected from agent writes": no file or folder above it owned by the agent's uid, which the alias shares,
# or group/world writable), so /etc/cloudroom and storage.json stay root's, readable through the group.
# Claude Code's updater stays off (Core sets DISABLE_AUTOUPDATER too).
RUN useradd --create-home --user-group --shell /bin/bash cloudroom-agent \
 && groupadd -o -g "$(id -g cloudroom-agent)" cloudroom \
 && useradd -o -u "$(id -u cloudroom-agent)" -g cloudroom -M -d /home/cloudroom-agent -s /usr/sbin/nologin cloudroom \
 && install -d -m 750 -g cloudroom /etc/cloudroom && install -d -m 700 -o cloudroom-agent -g cloudroom-agent /code \
 && printf '{"agent_uid":%s,"agent_gid":%s,"cache_dir":"/var/cache/cloudroom-agent","cgroup_root":null,"agent_sudo":true}\n' \
      "$(id -u cloudroom-agent)" "$(id -g cloudroom-agent)" > /etc/cloudroom/storage.json \
 && chgrp cloudroom /etc/cloudroom/storage.json && chmod 640 /etc/cloudroom/storage.json
ENV DISABLE_AUTOUPDATER=1

COPY plugins/output-engine /opt/oe/plugins/output-engine
# MPFB into its own Blender profile, checked against previs.mjs's pinned sums
RUN node /opt/oe/plugins/output-engine/skills/scene-blocking/scripts/previs.mjs setup \
      --profile /opt/blender-mpfb --blender /opt/blender/blender \
 && chmod -R a+rX /opt/blender-mpfb
# gpu.js and its imports (jobs.js pulls in brandkit.js and render.js, which reads render/presets.json)
COPY *.js /opt/oe/
COPY render /opt/oe/render
COPY room/entrypoint.sh room/watch.mjs room/render-job.mjs /opt/oe/room/
# the render pod image this room starts: point it at your own build of render/Dockerfile
ENV OE_RENDER_IMAGE=ghcr.io/example-org/oe-render:latest
LABEL org.opencontainers.image.source=https://github.com/JasonJosephIT/output-engine-oss
EXPOSE 9840
CMD ["/opt/oe/room/entrypoint.sh"]
