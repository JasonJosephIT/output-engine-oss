"""The render frame loop of the #9 pod contract, adapted from the #12 prototype. #38 reuses it on GPU pods.
  blender -b --factory-startup --python-exit-code 1 <render_dir>/scene.blend --python render.py -- <render_dir> <tmp_dir>

In: the finished .blend plus <render_dir>/request.json ({samples, resolution [w, h], frames [first, last]}).
Out, in <render_dir>: frames/frame_NNNN.png (16-bit RGBA, transparent film over a shadow catcher),
shadow/frame_NNNN.png (the shadow catcher pass, 16-bit), progress.json (written atomically after each
frame) and result.json ({status, frames_written, frames_expected, device, seconds_per_frame, files}).
Whoever runs Blender keeps blender.log and adds the log tail: the engine on the Mac, the supervisor on a pod.

Supervisor (a GPU pod's start command, #38):  python3 render.py --supervise <render_dir>
  Runs Blender on the request with its timeout_s, adds status (ok | failed | timeout), log_tail,
  blender.log, elapsed and pod_id to result.json, then removes its own pod with runpodctl.
"""
import json, os, shutil, subprocess, sys, time
from pathlib import Path


def write_json(path, data):
    tmp = Path(str(path) + ".tmp")
    tmp.write_text(json.dumps(data, indent=2))
    os.replace(tmp, path)


def remove_pod(pod):
    """Retries `runpodctl remove pod` every OE_REMOVE_RETRY_S (30 s) until it works; True once it
    has. After OE_REMOVE_GIVE_UP_S (30 min) it gives up: the engine's delete and reaper are the backstop."""
    end = time.time() + float(os.environ.get("OE_REMOVE_GIVE_UP_S", 1800))
    while True:
        try:
            if subprocess.run(["runpodctl", "remove", "pod", pod], timeout=120).returncode == 0:
                return True
        except (OSError, subprocess.SubprocessError) as e:
            print(f"runpodctl remove pod {pod}: {e!r}", file=sys.stderr)
        if time.time() >= end:
            return False
        time.sleep(float(os.environ.get("OE_REMOVE_RETRY_S", 30)))


def supervise(render_dir):
    started, pod = time.time(), os.environ.get("RUNPOD_POD_ID")
    if render_dir is None:  # the image's default command: no request, so nothing to render
        print("usage: render.py --supervise <render_dir>", file=sys.stderr)
        if pod:
            remove_pod(pod)
        return False
    result_file, log_file = render_dir / "result.json", render_dir / "blender.log"
    try:
        old = json.loads(result_file.read_text())
    except (OSError, ValueError):
        old = {}
    # Runpod restarts an exiting container: one whose render is done only retries its removal
    if pod and old.get("pod_id") == pod:
        return remove_pod(pod)
    result_file.unlink(missing_ok=True)
    try:
        req = json.loads((render_dir / "request.json").read_text())
        status = "failed"
        with open(log_file, "w") as log:
            proc = subprocess.Popen([os.environ.get("BLENDER", "blender"), "-b", "--factory-startup",
                                     "--python-exit-code", "1", str(render_dir / req["blend"]), "--python",
                                     __file__, "--", str(render_dir), "/tmp/oe-frames"],
                                    stdout=log, stderr=subprocess.STDOUT)
            try:
                status = "ok" if proc.wait(timeout=req["timeout_s"]) == 0 else "failed"
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
                status = "timeout"
        try:
            result = json.loads(result_file.read_text())
        except (OSError, ValueError):
            result = {}
        if result.get("status") != "ok" and status == "ok":
            status = "failed"
        write_json(result_file, {**result, "status": status, "pod_id": pod,
                                 "log_tail": log_file.read_text(errors="replace").splitlines()[-30:],
                                 "files": result.get("files", []) + [{"name": "blender.log",
                                                                      "bytes": log_file.stat().st_size}],
                                 "elapsed": round(time.time() - started, 1)})
    except Exception as e:  # a bad request: the engine sees a failed result instead of waiting it out
        write_json(result_file, {"status": "failed", "error": repr(e), "pod_id": pod, "files": [],
                                 "elapsed": round(time.time() - started, 1)})
    finally:
        removed = not pod or remove_pod(pod)
    return removed


if sys.argv[1:2] == ["--supervise"]:
    sys.exit(0 if supervise(Path(sys.argv[2]) if len(sys.argv) > 2 else None) else 1)

import bpy  # the frame loop runs inside Blender

render_dir, tmp = (Path(a) for a in sys.argv[sys.argv.index("--") + 1:][:2])
req = json.loads((render_dir / "request.json").read_text())
scene = bpy.context.scene
started = time.time()

missing = [i.filepath for i in bpy.data.images
           if i.source == "FILE" and not i.packed_file and not os.path.exists(bpy.path.abspath(i.filepath))]
missing += [l.filepath for l in bpy.data.libraries if not os.path.exists(bpy.path.abspath(l.filepath))]
if missing:
    write_json(render_dir / "progress.json", {"state": "missing_files", "missing": missing})
    sys.exit(3)

prefs = bpy.context.preferences.addons["cycles"].preferences
device, device_names = "CPU", []
for kind in ("OPTIX", "CUDA", "METAL"):
    try:
        prefs.compute_device_type = kind
    except TypeError:
        continue
    prefs.refresh_devices()
    gpus = [d for d in prefs.devices if d.type == kind]
    if gpus:
        for d in prefs.devices:
            d.use = d.type == kind
        device, device_names = kind, [d.name for d in gpus]
        break
scene.cycles.device = "CPU" if device == "CPU" else "GPU"
scene.cycles.samples = req["samples"]
scene.cycles.use_denoising = True
scene.cycles.denoiser = "OPENIMAGEDENOISE"
scene.cycles.denoising_use_gpu = device != "CPU"
scene.render.use_persistent_data = True
scene.render.resolution_x, scene.render.resolution_y = req["resolution"]
scene.render.resolution_percentage = 100
scene.render.film_transparent = True
img = scene.render.image_settings
img.file_format, img.color_mode, img.color_depth = "PNG", "RGBA", "16"

# the shadow pass goes out through the compositor, one file per frame, beside the frame
bpy.context.view_layer.cycles.use_pass_shadow_catcher = True
tree = bpy.data.node_groups.new("shadow", "CompositorNodeTree")
scene.compositing_node_group = tree
layers = tree.nodes.new("CompositorNodeRLayers")
shadow_out = tree.nodes.new("CompositorNodeOutputFile")
shadow_out.format.media_type = "IMAGE"
shadow_out.format.file_format, shadow_out.format.color_mode, shadow_out.format.color_depth = "PNG", "RGB", "16"
shadow_out.directory = str(tmp)
shadow_out.file_output_items.new("RGBA", "shadow")
tree.links.new(layers.outputs["Shadow Catcher"], shadow_out.inputs[0])
image_out = tree.nodes.new("NodeGroupOutput")
tree.interface.new_socket("Image", in_out="OUTPUT", socket_type="NodeSocketColor")
tree.links.new(layers.outputs["Image"], image_out.inputs[0])

first, last = req["frames"]
for d in ("frames", "shadow"):
    (render_dir / d).mkdir(exist_ok=True)
tmp.mkdir(parents=True, exist_ok=True)
times = []
for f in range(first, last + 1):
    t = time.time()
    scene.frame_set(f)
    name = f"frame_{f:04d}.png"
    scene.render.filepath = str(tmp / name)
    shadow_out.file_name = f"shadow_{f:04d}"
    bpy.ops.render.render(write_still=True)
    shutil.move(tmp / name, render_dir / "frames" / name)
    shutil.move(next(tmp.glob(f"shadow_{f:04d}*.png")), render_dir / "shadow" / name)
    times.append(round(time.time() - t, 2))
    write_json(render_dir / "progress.json", {
        "state": "rendering", "frame": len(times), "of": last - first + 1, "device": device,
        "device_names": device_names, "frame_seconds": times, "updated_at": time.time()})

files = [f"{d}/{p.name}" for d in ("frames", "shadow") for p in sorted((render_dir / d).glob("*.png"))]
n = last - first + 1
written = len(list((render_dir / "frames").glob("*.png")))
write_json(render_dir / "result.json", {
    "status": "ok" if written == n else "failed", "frames_written": written, "frames_expected": n,
    "device": device, "device_names": device_names,
    "seconds_per_frame": round(sum(times) / len(times), 2) if times else None,
    "blender_seconds": round(time.time() - started, 1),
    "files": [{"name": f, "bytes": (render_dir / f).stat().st_size} for f in files]})
