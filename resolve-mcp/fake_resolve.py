"""An in-memory stand-in for the DaVinci Resolve API.

Same method names as the real thing, so every tool in server.py is one code path.
Its own file because both server.py and resolve_bridge.py import it, and the bridge
runs under Resolve's embedded Python, where `mcp` does not exist.
"""

import os

class FakeClip:
    def __init__(self, name): self.name = name
    def GetName(self): return self.name
    def GetClipProperty(self):
        return {"Duration": "00:00:10:00", "Resolution": "1920x1080", "FPS": "24"}

class FakeItem:
    def __init__(self, name, start, end):
        self.name, self.start, self.end, self.grade = name, start, end, {}
    def GetName(self): return self.name
    def GetStart(self): return self.start
    def GetEnd(self): return self.end
    def SetLUT(self, node_index, path): self.grade["lut"] = (node_index, path); return True
    def SetCDL(self, cdl): self.grade["cdl"] = cdl; return True

class FakeTimeline:
    def __init__(self, name):
        self.name, self.tracks, self.markers = name, {("video", 1): []}, {}
    def GetName(self): return self.name
    def GetItemListInTrack(self, track_type, track_index):
        return list(self.tracks.get((track_type, track_index), []))
    def AddMarker(self, frame, color, name, note, duration):
        if frame in self.markers: return False
        self.markers[frame] = {"color": color, "name": name, "note": note}
        return True
    def ApplyGradeFromDRX(self, path, grade_mode, items):
        for it in items: it.grade["drx"] = path
        return True

class FakeMediaPool:
    def __init__(self, project): self.project = project
    def GetRootFolder(self): return self
    def GetClipList(self): return list(self.project.clips)
    def ImportMedia(self, paths):
        made = [FakeClip(os.path.basename(p)) for p in paths]
        self.project.clips += made
        return made
    def CreateEmptyTimeline(self, name):
        self.project.timelines.append(FakeTimeline(name))
        self.project.current = self.project.timelines[-1]
        return self.project.current
    def AppendToTimeline(self, entries):
        t = self.project.current
        if t is None: return []
        made = [FakeItem(e["mediaPoolItem"].GetName(), e.get("startFrame", 0),
                         e.get("endFrame", 0)) for e in entries]
        t.tracks[("video", 1)] += made
        return made

class FakeProject:
    def __init__(self, name):
        self.name, self.timelines, self.current = name, [], None
        self.clips = [FakeClip("A001.mov"), FakeClip("B002.mov")]
        self.pool, self.settings, self.jobs = FakeMediaPool(self), {}, {}
    def GetName(self): return self.name
    def GetMediaPool(self): return self.pool
    def GetTimelineCount(self): return len(self.timelines)
    def GetTimelineByIndex(self, i):
        return self.timelines[i - 1] if 1 <= i <= len(self.timelines) else None
    def GetCurrentTimeline(self): return self.current
    def SetCurrentTimeline(self, timeline): self.current = timeline; return True
    def GetRenderPresetList(self): return ["H.265 Master", "YouTube 1080p"]
    def LoadRenderPreset(self, name): return name in self.GetRenderPresetList()
    def SetRenderSettings(self, settings): self.settings.update(settings); return True
    def AddRenderJob(self):
        job_id = f"job{len(self.jobs) + 1}"
        self.jobs[job_id] = {"JobStatus": "Ready", "CompletionPercentage": 0, **self.settings}
        return job_id
    def StartRendering(self, job_id):
        if job_id not in self.jobs: return False
        self.jobs[job_id].update({"JobStatus": "Complete", "CompletionPercentage": 100})
        return True
    def GetRenderJobStatus(self, job_id): return dict(self.jobs.get(job_id, {}))

class FakeProjectManager:
    def __init__(self):
        self.projects = {"Demo": FakeProject("Demo"), "Archive": FakeProject("Archive")}
        self.current = self.projects["Demo"]
    def GetProjectListInCurrentFolder(self): return list(self.projects)
    def LoadProject(self, name):
        p = self.projects.get(name)
        if p: self.current = p
        return p
    def GetCurrentProject(self): return self.current

class FakeResolve:
    def __init__(self): self.pm = FakeProjectManager()
    def GetProjectManager(self): return self.pm
    def GetProductName(self): return "DaVinci Resolve Studio (fake)"
    def GetVersionString(self): return "21.1.0 (fake)"
