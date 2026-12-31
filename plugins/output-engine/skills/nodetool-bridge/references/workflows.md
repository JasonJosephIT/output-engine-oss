# NodeTool workflows

Written against NodeTool's repo docs (2026-09-25); the installed desktop app is 0.7.0 and may lag
`main`. Treat node type names below as patterns to look for, not guarantees: always read the live
workflow with `workflow <id>` before building params.

## Finding a workflow's params

A workflow is a graph (`graph.nodes`, `graph.edges`). Its params are its **Input nodes**: nodes whose
`type` contains `.input.` or ends in `Input` (for example `nodetool.input.StringInput`,
`nodetool.input.ImageInput`, `nodetool.input.AudioInput`, `nodetool.input.IntegerInput`). The param
key is the node's `data.name`; `data.value` is its default. `workflow <id>` lists them as `inputs`,
and the node types that produce results (`.output.` / `…Output`) as `outputs`. If the response has an
`input_schema`, it is authoritative for types and required fields.

Param value shapes:

| Input type | Value |
|---|---|
| String / Text | `"a plain string"` |
| Integer / Float / Boolean | a JSON number or boolean |
| Image / Video / Audio | `{"type": "image", "uri": "file:///abs/path.png"}` (type `video` / `audio` likewise) |

Leave out params you do not need; the node default applies. `workflow <id> --full` shows the whole
graph when you need to see which model or provider a node uses (`data.model`).

## Templates → runnable workflows

`examples` lists templates (`package_name`, `name`, `description`, `tags`). A template is not run
directly: `import-example <package_name> <name>` fetches its full graph
(`GET /api/workflows/examples/{package}/{name}`), saves it as a new private workflow
(`POST /api/workflows`), and records `name → id` in `engine.json` under `nodetool_workflows`. Later
imports of the same name reuse that id while it still exists in NodeTool.

```json
"nodetool_workflows": { "Image Generation": "wf_1a2b", "Image To Video": "wf_3c4d" }
```

Pick by `tags` and `description`, then confirm with `workflow <id>` that the inputs match the job.

## Per modality

| Job | Look for | Inputs you fill | Output |
|---|---|---|---|
| Image (text to image) | a template tagged image / text-to-image; a generation node whose `data.model` names the provider | prompt = locked descriptors + style prefix; size or aspect if exposed | image asset → `.png`/`.jpg` |
| Image with references | an image workflow with an `ImageInput` (image-to-image, reference or edit) | prompt + each `refs/` file as an image input | image asset |
| Image to video | a template tagged video / image-to-video with an `ImageInput` | the approved still (a `generated/` file or sheet ref) as the image; a motion prompt; duration if exposed | video asset → `.mp4` |
| Speech (ElevenLabs) | a text-to-speech workflow using a node from the `elevenlabs` package (or a TTS node whose model provider is ElevenLabs) | the script line exactly as approved; voice id if exposed | audio asset → `.mp3` |
| Music | a template tagged music / audio generation | a prompt naming genre, mood, tempo and length from the approved `post` or `art` record | audio asset → `.mp3`/`.wav` |

Notes:

- Speech and music need their provider key in NodeTool's Settings (ElevenLabs for speech). A run
  that fails with a missing-key error is fixed there, not in the project.
- Video and music runs are slow and costly: state the model, duration and count first.
- Voice of a real person needs voice consent on the character sheet; missing consent is a blocker.
- Run one job per call. For a storyboard, loop over the approved shots, one `run` per shot, each
  with its own `--slug` (e.g. `shot-03`) and the same `--record`.

## Outputs

`POST /api/workflows/{id}/run` returns `{job_id, workflow_id, status, outputs: {<node name>: value}, error}`.
The script handles each output value:

- an object with `uri` (asset reference): downloaded from the uri (absolute URL, a path on the
  NodeTool server, `file://`, or `data:`), else from `/api/storage/<path>`;
- an object with inline `data` (base64 or bytes): written directly;
- a list of asset references: one file each;
- a non-empty string: written as `.txt`;
- anything else: returned under `values`, no file.

Every file gets a `<file>.json` sidecar with `tool: "nodetool"`, the models named in the graph,
the prompt param, all params as `inputs`, `source_ids` (workflow id and name, job id, output node,
asset id), `cost_if_known` and `engine_record`.
