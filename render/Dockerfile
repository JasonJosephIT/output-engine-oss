# The GPU render pod image (#38): Ubuntu 24.04 + pinned Blender + this folder's render.py and
# build_scene.py. No keys, nothing else. Built from the #12 prototype's image.
# No nvidia/cuda base: Blender ships its own CUDA/OptiX kernels and needs only the host driver, which
# the NVIDIA container runtime mounts when the env vars below are set. Don't strip Blender's HIP or
# oneAPI kernels to save space: it breaks Blender. Runpod injects runpodctl at /usr/bin/runpodctl.
# Pinned: the base by digest (ubuntu:24.04 on 2026-10-15), Blender by version and the sha256 from
# download.blender.org/release/Blender5.2/blender-5.2.2.sha256. Bump all three together.
FROM ubuntu:24.04@sha256:534baea6a22c03a63003dbc8dbe78fe34bc0d7e595d9a9dc9834884ff530eb55
ARG BLENDER=5.2.2
ARG BLENDER_SHA256=84098912789dc450e95697c4184fb8a90acbe5111c2ba4aede3fecb57806a168
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl xz-utils python3 \
      libx11-6 libxi6 libxxf86vm1 libxfixes3 libxrender1 libxext6 libxkbcommon0 libsm6 libice6 libgl1 libegl1 \
 && curl -fsSL -o /tmp/blender.tar.xz "https://download.blender.org/release/Blender${BLENDER%.*}/blender-${BLENDER}-linux-x64.tar.xz" \
 && echo "${BLENDER_SHA256}  /tmp/blender.tar.xz" | sha256sum -c - \
 && tar -xJf /tmp/blender.tar.xz -C /opt && rm /tmp/blender.tar.xz \
 && mv "/opt/blender-${BLENDER}-linux-x64" /opt/blender \
 && ln -s /opt/blender/blender /usr/local/bin/blender \
 && (ldd /opt/blender/blender | grep 'not found' || echo 'ldd: all libs found') \
 && apt-get purge -y xz-utils && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*
ENV NVIDIA_VISIBLE_DEVICES=all NVIDIA_DRIVER_CAPABILITIES=compute,utility,graphics
LABEL org.opencontainers.image.source=https://github.com/JasonJosephIT/output-engine-oss
COPY render.py build_scene.py presets.json /opt/oe/
# a pod's dockerStartCmd runs: python3 /opt/oe/render.py --supervise /workspace/renders/<rid>.
# Without one, the default fails fast: no render dir, so it removes its own pod and exits 1.
CMD ["python3", "/opt/oe/render.py", "--supervise"]
