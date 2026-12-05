# Media backend

The Python service implements image generation through an external ComfyUI instance, Edge TTS, vocabulary quiz MP4 rendering, and quiz-card PDF export. The MCP client connects to this service through `LOOP_MCP_MEDIA_URL`.

## Run locally

Use Python 3.11 or newer. From this directory:

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
export LOOP_MCP_MEDIA_DIRECTORY="$PWD/data"
export COMFYUI_BASE_URL=http://127.0.0.1:8188
python -m media_backend
```

On Windows, activate the environment using `.venv\Scripts\Activate.ps1` and set environment variables with PowerShell's `$env:` syntax.

The backend defaults to `http://127.0.0.1:8001`. Set `LOOP_MCP_MEDIA_URL` to that origin when starting Media MCP. Set the same absolute `LOOP_MCP_MEDIA_DIRECTORY` for both processes. For remote backend access, use a shared mount at the same path. The Python service accepts prepared Media job directories and quiz inputs within the scratch root or the optional shared root set by `LOOP_MCP_MEDIA_ARTIFACT_ROOT`. Use the same absolute shared root in both processes.

`LOCAL_SERVICE_HOST` and `LOCAL_SERVICE_PORT` override the listen address. Non-loopback binding requires `LOCAL_SERVICE_TOKEN`; provide the same value as `LOOP_MCP_MEDIA_TOKEN` to Media MCP. Use a single Python worker because job state lives in memory. Put remote deployments behind an authenticated TLS endpoint.

For MCP-managed startup, install these dependencies and configure `LOOP_MCP_MEDIA_MODE=managed` in the Media MCP process. Managed mode uses its own loopback port and bearer token and closes its Python process when idle or when MCP exits.

## Providers

- **ComfyUI**: start it separately on your CPU/GPU host. Put checkpoint weights there under its `models/checkpoints` directory or configure ComfyUI with an external model directory. Use `COMFYUI_CHECKPOINT` to select the filename. For FLUX, set `COMFYUI_MODEL_KIND=flux` and set `COMFYUI_FLUX_DIFFUSION_MODEL`, `COMFYUI_FLUX_CLIP_L`, `COMFYUI_FLUX_T5XXL` and `COMFYUI_FLUX_VAE` to the corresponding filenames available to ComfyUI. The bundled workflow JSON is in `media_backend/workflows/`. Optional `COMFYUI_WORKFLOW_PATH` and `COMFYUI_FLUX_WORKFLOW_PATH` select custom compatible workflows. The image health check queries the selected loaders for their model lists and reports any missing model settings. It does not submit a generation job.
- **Edge TTS**: installed via `requirements.txt`. Speech synthesis sends text to the upstream service and requires outbound network access. The backend preserves voice, rate, pitch, volume and sentence timings.
- **Vocabulary video**: set `FFMPEG_PATH` to an FFmpeg executable with H.264 and AAC encoding, or use the executable provided by `imageio-ffmpeg`. The quiz template renders the question, countdown and answer with the accompanying audio.
- **Vocabulary PDF**: Pillow renders the same question and answer cards side by side. Install system fonts with Chinese and IPA coverage for both outputs. Both renderers accept optional single-line watermark text through `style.watermark.text`. The backend renders it using the installed fonts.

## Verify

`GET /health/live` checks that the backend is up. `/v1/image/health`, `/v1/tts/health`, and `/v1/video/health` check their corresponding dependencies. The Edge TTS check reports installation status without calling the upstream service. `GET /v1/video/vocabulary-quiz/pdf/health` checks PDF support. `POST /health/output` with `{ "directory": "<absolute-directory>" }` verifies that the backend can write to the scratch root or a configured shared output directory.

Run `python -m unittest discover -s tests -v` to test storage and authorization, image and TTS with provider fixtures, and a real PDF and FFmpeg video render. Tests use synthetic inputs and do not send requests to ComfyUI or Edge.
