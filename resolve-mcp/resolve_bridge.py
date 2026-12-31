"""OutPut Bridge — relays DaVinci Resolve API calls over a loopback socket.

The free edition of Resolve has no external scripting, but a script started from
Workspace > Scripts gets a `resolve` object. Run this from that menu and OutPut's
MCP server (resolve-mcp/server.py) can reach Resolve through 127.0.0.1.

Standard library only: this has to run under Resolve's embedded Python as well as
under a plain python3. `python3 resolve_bridge.py` with RESOLVE_MCP_FAKE=1 drives
the in-memory fake instead, which is how the tests exercise the whole path.
"""

import datetime
import json
import os
import socket
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SUPPORT = os.path.expanduser("~/Library/Application Support/Blackmagic Design/DaVinci Resolve")
PORT = int(os.environ.get("RESOLVE_BRIDGE_PORT") or 47321)
STATUS = os.environ.get("RESOLVE_BRIDGE_STATUS") or os.path.join(SUPPORT, "output-bridge.json")

def root_object():
    """What to hand out as handle 0: Resolve itself, or the fake. (object, faking)."""
    inside = globals().get("resolve")  # Resolve gives menu scripts this global
    if inside is not None:
        return inside, False
    if os.environ.get("RESOLVE_MCP_FAKE") == "1":
        if HERE not in sys.path:
            sys.path.insert(0, HERE)
        from fake_resolve import FakeResolve
        return FakeResolve(), True
    try:
        import DaVinciResolveScript as dvr
        outside = dvr.scriptapp("Resolve")
    except Exception:
        outside = None
    if outside is None:
        sys.exit("no Resolve to bridge to: run this from Workspace > Scripts inside Resolve")
    return outside, False

def encode(value, table):
    """JSON for what crosses the wire; anything else becomes a handle the caller can call."""
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, (list, tuple)):
        return [encode(v, table) for v in value]
    if isinstance(value, dict):
        return {str(k): encode(v, table) for k, v in value.items()}
    handle = len(table)
    table[handle] = value
    return {"$obj": handle, "type": type(value).__name__}

def lookup(handle, table):
    if handle not in table:
        raise LookupError("no such object handle: %r" % (handle,))
    return table[handle]

def decode(value, table):
    """The reverse: {"$obj": h} is the object this session handed out under that handle."""
    if isinstance(value, dict):
        if "$obj" in value:
            return lookup(value["$obj"], table)
        return {k: decode(v, table) for k, v in value.items()}
    if isinstance(value, list):
        return [decode(v, table) for v in value]
    return value

def answer(request, table, faking):
    """One request: a named method call on an object this session handed out, and nothing else."""
    handle = request.get("obj", 0)
    obj, method = lookup(handle, table), request.get("method") or ""
    if handle == 0 and method == "$ping":  # the bridge's own verbs, on the root object only
        ask = lambda name: getattr(obj, name)() if hasattr(obj, name) else None
        return {"pong": True, "fake": faking,
                "product": ask("GetProductName"), "version": ask("GetVersionString")}
    if handle == 0 and method == "$stop":
        return "stopping"
    if method.startswith("_"):
        raise AttributeError("private methods are not callable over the bridge: " + method)
    call = getattr(obj, method, None)
    if not callable(call):
        raise AttributeError("no such method: " + method)
    return encode(call(*decode(request.get("args") or [], table)), table)

def write_status():
    try:
        os.makedirs(os.path.dirname(STATUS), exist_ok=True)
        with open(STATUS, "w") as f:
            json.dump({"port": PORT, "pid": os.getpid(),
                       "started": datetime.datetime.now().isoformat()}, f)
    except Exception:
        pass  # the status file is a convenience, never a reason not to serve

def serve():
    root, faking = root_object()
    table = {0: root}
    listener = socket.socket()
    listener.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    listener.bind(("127.0.0.1", PORT))  # loopback only: nothing off this machine can call in
    listener.listen(1)
    write_status()
    print("OutPut bridge listening on 127.0.0.1:%d" % PORT, flush=True)
    running = True
    while running:
        try:
            conn, _ = listener.accept()
        except OSError:
            break
        conn.settimeout(120)  # an idle client cannot wedge the bridge for the next one
        try:
            with conn, conn.makefile("rw", encoding="utf-8", newline="\n",
                                     errors="replace") as stream:
                for line in stream:
                    request = {}
                    try:
                        parsed = json.loads(line)  # anything but an object has no id to echo
                        if not isinstance(parsed, dict):
                            raise ValueError("request must be a JSON object")
                        request = parsed
                        reply = {"id": request.get("id"),
                                 "result": answer(request, table, faking)}
                    except Exception as e:  # a bad request is a reply, not the end of the bridge
                        reply = {"id": request.get("id"), "error": str(e) or type(e).__name__}
                    stream.write(json.dumps(reply) + "\n")
                    stream.flush()
                    if request.get("method") == "$stop" and "result" in reply:
                        running = False
                        break
        except Exception:
            pass  # the caller went away, or went quiet: hang up and wait for the next one
    listener.close()

serve()
