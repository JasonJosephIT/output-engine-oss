# /// script
# requires-python = ">=3.12"
# dependencies = ["mcp<2"]
# ///
"""DaVinci Resolve as MCP tools, over stdio.

Run it as `uv run --with mcp resolve-mcp/server.py` (the MCP tab's "Add DaVinci
Resolve" preset), or plainly as `uv run resolve-mcp/server.py` — the metadata
block above is what makes both work.

Resolve must be running. External scripting is a Resolve Studio feature; on the free
edition run `server.py --install-bridge` once and then Workspace > Scripts > Utility >
OutPut Bridge inside Resolve each session, and the calls go over a loopback socket
instead. Set RESOLVE_MCP_FAKE=1 to talk to an in-memory fake, which is how the tests
exercise every tool without Resolve installed.
"""

import functools
import itertools
import json
import os
import shutil
import socket
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
from fake_resolve import FakeResolve

BRIDGE_SCRIPT = os.path.join(HERE, "resolve_bridge.py")
BRIDGE_MENU = os.path.expanduser("~/Library/Application Support/Blackmagic Design"
                                 "/DaVinci Resolve/Fusion/Scripts/Utility/OutPut Bridge.py")

def install_bridge():
    """Put the bridge where Resolve's Scripts menu looks for it."""
    os.makedirs(os.path.dirname(BRIDGE_MENU), exist_ok=True)
    shutil.copyfile(BRIDGE_SCRIPT, BRIDGE_MENU)
    print("installed the bridge at %s\n"
          "1. Restart DaVinci Resolve once, so the Scripts menu picks it up.\n"
          "2. Each session: Workspace > Scripts > Utility > OutPut Bridge." % BRIDGE_MENU)

# Before `mcp` is imported, so installing the bridge works without it.
if __name__ == "__main__" and "--install-bridge" in sys.argv:
    install_bridge()
    raise SystemExit(0)

from mcp.server.fastmcp import FastMCP

mcp = FastMCP("resolve")

# The macOS defaults, used when the environment does not say otherwise.
DEFAULT_MODULES = ("/Library/Application Support/Blackmagic Design/DaVinci Resolve"
                   "/Developer/Scripting/Modules")
DEFAULT_LIB = ("/Applications/DaVinci Resolve/DaVinci Resolve.app/Contents"
               "/Libraries/Fusion/fusionscript.so")
UNAVAILABLE = ("DaVinci Resolve is not running or external scripting is unavailable "
               "(Resolve Studio is required for external scripting)")
NO_BRIDGE = (" On the free edition, run Workspace > Scripts > Utility > OutPut Bridge "
             "inside Resolve first.")
BRIDGE_PORT = int(os.environ.get("RESOLVE_MCP_BRIDGE_PORT") or 47321)

_fake = None
_mode = None
_remote = None

def faking() -> bool:
    return os.environ.get("RESOLVE_MCP_FAKE") == "1"

def get_resolve():
    """The Resolve app object: the fake, external scripting, or the in-Resolve bridge."""
    global _fake, _mode, _remote
    if faking():
        if _fake is None:
            _fake = FakeResolve()
        _mode = "fake"
        return _fake
    if _remote is not None:
        return _remote  # the bridge already answered a $ping: no need to ask again
    api = os.environ.get("RESOLVE_SCRIPT_API")
    modules = os.path.join(api, "Modules") if api else DEFAULT_MODULES
    if modules not in sys.path:
        sys.path.append(modules)
    os.environ.setdefault("RESOLVE_SCRIPT_LIB", DEFAULT_LIB)
    try:
        import DaVinciResolveScript as dvr
        resolve = dvr.scriptapp("Resolve")
    except Exception:
        resolve = None  # the free edition has no external scripting at all: try the bridge
    if resolve is not None:
        _mode = "direct"
        return resolve
    try:
        bridge_call(0, "$ping", ())
    except Exception as e:
        raise RuntimeError(UNAVAILABLE + NO_BRIDGE) from e
    _mode = "bridge"
    _remote = Remote(0)
    return _remote

# --- The bridge ---------------------------------------------------------------------
# A script running inside Resolve answers method calls on 127.0.0.1, one JSON object per
# line. Objects never cross: each side refers to them by the handle the bridge gave out.

_ids = itertools.count(1)
_stream = None

def pack(value):
    if isinstance(value, Remote):
        return {"$obj": value.handle}
    if isinstance(value, (list, tuple)):
        return [pack(v) for v in value]
    if isinstance(value, dict):
        return {k: pack(v) for k, v in value.items()}
    return value

def unpack(value):
    if isinstance(value, dict):
        return (Remote(value["$obj"]) if "$obj" in value
                else {k: unpack(v) for k, v in value.items()})
    if isinstance(value, list):
        return [unpack(v) for v in value]
    return value

def bridge_call(handle, method, args):
    """Call a method inside Resolve. One socket per server process, reconnected if it dies."""
    global _stream, _remote
    request = json.dumps({"id": next(_ids), "obj": handle, "method": method,
                          "args": [pack(a) for a in args]}) + "\n"
    for attempt in (1, 2):
        reused, sent = _stream is not None, False
        try:
            if _stream is None:
                sock = socket.create_connection(("127.0.0.1", BRIDGE_PORT), timeout=60)
                _stream = sock.makefile("rw", encoding="utf-8", newline="\n")
            _stream.write(request)
            _stream.flush()
            sent = True
            line = _stream.readline()
            if not line:
                raise OSError("the OutPut bridge closed the connection")
            break
        except socket.timeout:
            _stream = None
            if sent:  # it may be running inside Resolve already: never send it twice
                raise RuntimeError("bridge timeout: " + method) from None
            raise
        except OSError as e:
            _stream = None
            _remote = None  # re-$ping next time, so a dead bridge says how to start one
            if sent:  # the bridge may have run it before dying: never send it twice
                raise RuntimeError("bridge connection lost after sending: " + method) from e
            if attempt == 2 or not reused:  # only a carried-over connection is worth retrying
                raise
    reply = json.loads(line)
    if "error" in reply:
        raise RuntimeError(reply["error"])
    return unpack(reply.get("result"))

class Remote:
    """An object living inside Resolve: every method call on it goes down the socket."""
    def __init__(self, handle):
        self.handle = handle

    def __getattr__(self, name):
        if name.startswith("_"):
            raise AttributeError(name)
        return lambda *args: bridge_call(self.handle, name, args)

def tool(fn):
    """Register fn as an MCP tool whose failures come back as text, not as a dead server."""
    @functools.wraps(fn)
    def wrapper(*args, **kwargs):
        try:
            out = fn(*args, **kwargs)
        except Exception as e:  # a tool error is a result, never a crash
            return str(e) or type(e).__name__
        return out if isinstance(out, str) else json.dumps(out)
    return mcp.tool()(wrapper)

def checked(path: str) -> str:
    """Paths come from a model, so only absolute ones with no `..` are allowed through."""
    if not os.path.isabs(path) or ".." in path.split(os.sep):
        raise ValueError(f"path must be absolute and contain no '..': {path}")
    return path

def project():
    p = get_resolve().GetProjectManager().GetCurrentProject()
    if p is None:
        raise RuntimeError("no project is open")
    return p

def timeline():
    t = project().GetCurrentTimeline()
    if t is None:
        raise RuntimeError("no timeline is open")
    return t

def clips():
    return project().GetMediaPool().GetRootFolder().GetClipList() or []

def item_at(item_index: int, track_type: str = "video", track_index: int = 1):
    items = timeline().GetItemListInTrack(track_type, track_index) or []
    if not 1 <= item_index <= len(items):
        raise ValueError(f"no item {item_index} on {track_type} track {track_index} "
                         f"({len(items)} items)")
    return items[item_index - 1]

@tool
def resolve_status() -> str:
    """Report whether Resolve is reachable, its product and version, and the open project
    and timeline. Reads only; changes nothing."""
    r = get_resolve()
    p = r.GetProjectManager().GetCurrentProject()
    t = p.GetCurrentTimeline() if p else None
    return {"mode": _mode, "fake": faking(),
            "product": r.GetProductName(), "version": r.GetVersionString(),
            "project": p.GetName() if p else None, "timeline": t.GetName() if t else None}

@tool
def list_projects() -> str:
    """List the project names in the current project-manager folder. Changes nothing."""
    return get_resolve().GetProjectManager().GetProjectListInCurrentFolder() or []

@tool
def open_project(name: str) -> str:
    """Load a project by name, making it the current project. Changes what Resolve has open."""
    p = get_resolve().GetProjectManager().LoadProject(name)
    if not p:
        raise RuntimeError(f"could not open project: {name}")
    return f"opened project {p.GetName()}"

@tool
def project_info() -> str:
    """Name, timeline count and current timeline of the open project. Changes nothing."""
    p = project()
    t = p.GetCurrentTimeline()
    return {"name": p.GetName(), "timelines": p.GetTimelineCount(),
            "current_timeline": t.GetName() if t else None}

@tool
def list_media_pool_clips() -> str:
    """List the clips in the media pool's root folder with their properties. Changes nothing."""
    out = []
    for i, c in enumerate(clips(), 1):
        props = c.GetClipProperty() or {}
        out.append({"index": i, "name": c.GetName(), "duration": props.get("Duration"),
                    "resolution": props.get("Resolution"), "fps": props.get("FPS")})
    return out

@tool
def import_media(paths: list[str]) -> str:
    """Import media files into the media pool. Adds clips to the open project; every path
    must be absolute and contain no '..'."""
    wanted = [checked(p) for p in paths]
    made = project().GetMediaPool().ImportMedia(wanted) or []
    return {"imported": len(made), "names": [c.GetName() for c in made]}

@tool
def create_timeline(name: str) -> str:
    """Create an empty timeline and make it current. Adds a timeline to the open project."""
    t = project().GetMediaPool().CreateEmptyTimeline(name)
    if not t:
        raise RuntimeError(f"could not create timeline: {name}")
    return f"created timeline {t.GetName()}"

@tool
def list_timelines() -> str:
    """List the timelines in the open project. Changes nothing."""
    p = project()
    return [p.GetTimelineByIndex(i).GetName() for i in range(1, p.GetTimelineCount() + 1)]

@tool
def open_timeline(name: str) -> str:
    """Make a timeline the current one, by name. Changes what Resolve has open."""
    p = project()
    for i in range(1, p.GetTimelineCount() + 1):
        t = p.GetTimelineByIndex(i)
        if t.GetName() == name:
            p.SetCurrentTimeline(t)
            return f"opened timeline {name}"
    raise RuntimeError(f"no such timeline: {name}")

@tool
def append_to_timeline(clip_name: str, start_frame: int | None = None,
                       end_frame: int | None = None) -> str:
    """Append a media pool clip, or a sub-range of it, to the end of the current timeline.
    Edits the timeline. Omit the frames to append the whole clip."""
    clip = next((c for c in clips() if c.GetName() == clip_name), None)
    if clip is None:
        raise RuntimeError(f"no clip named {clip_name} in the media pool")
    entry = {"mediaPoolItem": clip}
    if start_frame is not None:
        entry["startFrame"] = start_frame
    if end_frame is not None:
        entry["endFrame"] = end_frame
    made = project().GetMediaPool().AppendToTimeline([entry]) or []
    if not made:
        raise RuntimeError(f"could not append {clip_name} to the timeline")
    return {"appended": [i.GetName() for i in made]}

@tool
def list_timeline_items(track_type: str = "video", track_index: int = 1) -> str:
    """List the clips on one track of the current timeline with their start and end frames.
    Changes nothing. The index is what set_clip_lut, set_clip_cdl and apply_grade_drx take,
    paired with the same track_type and track_index."""
    items = timeline().GetItemListInTrack(track_type, track_index) or []
    return [{"index": i, "name": it.GetName(), "start": it.GetStart(), "end": it.GetEnd()}
            for i, it in enumerate(items, 1)]

@tool
def add_marker(frame: int, color: str, name: str, note: str) -> str:
    """Add a marker to the current timeline at a frame. Edits the timeline. Colours are
    Resolve's own: Blue, Cyan, Green, Yellow, Red, Pink, Purple, Fuchsia, Rose, Lavender,
    Sky, Mint, Lemon, Sand, Cocoa, Cream."""
    if not timeline().AddMarker(frame, color, name, note, 1):
        raise RuntimeError(f"could not add a marker at frame {frame} (one may already be there)")
    return f"added marker {name} at frame {frame}"

@tool
def set_clip_lut(item_index: int, lut_path: str, track_type: str = "video",
                 track_index: int = 1) -> str:
    """Apply a LUT file to node 1 of a timeline clip's grade. Changes the grade. The item
    index is the one list_timeline_items gives for the same track. The path must be
    absolute and contain no '..'."""
    path = checked(lut_path)
    if not item_at(item_index, track_type, track_index).SetLUT(1, path):
        raise RuntimeError(f"Resolve refused the LUT: {lut_path}")
    return f"set LUT on item {item_index}"

@tool
def set_clip_cdl(item_index: int, slope: list[float], offset: list[float],
                 power: list[float], saturation: float, track_type: str = "video",
                 track_index: int = 1) -> str:
    """Apply an ASC CDL (slope, offset and power as three RGB numbers each, plus saturation)
    to node 1 of a timeline clip's grade. Changes the grade. The item index is the one
    list_timeline_items gives for the same track."""
    for name, rgb in (("slope", slope), ("offset", offset), ("power", power)):
        if len(rgb) != 3:
            raise ValueError(f"{name} needs three numbers, got {len(rgb)}")
    cdl = {"NodeIndex": "1", "Slope": " ".join(str(v) for v in slope),
           "Offset": " ".join(str(v) for v in offset),
           "Power": " ".join(str(v) for v in power), "Saturation": str(saturation)}
    if not item_at(item_index, track_type, track_index).SetCDL(cdl):
        raise RuntimeError("Resolve refused the CDL")
    return f"set CDL on item {item_index}"

@tool
def apply_grade_drx(item_index: int, drx_path: str, track_type: str = "video",
                    track_index: int = 1) -> str:
    """Apply a saved .drx grade to a timeline clip. Changes the grade. The item index is the
    one list_timeline_items gives for the same track. The path must be absolute and contain
    no '..'."""
    path = checked(drx_path)
    item = item_at(item_index, track_type, track_index)
    if not timeline().ApplyGradeFromDRX(path, 0, [item]):
        raise RuntimeError(f"Resolve refused the grade: {drx_path}")
    return f"applied {drx_path} to item {item_index}"

@tool
def list_render_presets() -> str:
    """List the render presets of the open project. Changes nothing."""
    return project().GetRenderPresetList() or []

@tool
def render(preset: str, target_dir: str, custom_name: str) -> str:
    """Add a render job for the current timeline and start it. Writes video files into
    target_dir, which must be absolute and contain no '..'; custom_name is a file name,
    not a path. Returns the job id for render_status."""
    if "/" in custom_name or ".." in custom_name:
        raise ValueError(f"custom_name must be a file name with no '/' or '..': {custom_name}")
    target = checked(target_dir)
    p = project()
    if not p.LoadRenderPreset(preset):
        raise RuntimeError(f"no such render preset: {preset}")
    p.SetRenderSettings({"TargetDir": target, "CustomName": custom_name})
    job_id = p.AddRenderJob()
    if not job_id:
        raise RuntimeError("Resolve would not add the render job")
    if not p.StartRendering(job_id):
        raise RuntimeError(f"Resolve would not start job {job_id}")
    return {"job_id": job_id, "target_dir": target_dir, "custom_name": custom_name}

@tool
def render_status(job_id: str) -> str:
    """Report a render job's status and progress. Changes nothing."""
    status = project().GetRenderJobStatus(job_id)
    if not status:
        raise RuntimeError(f"no such render job: {job_id}")
    return status

if __name__ == "__main__":
    mcp.run()
