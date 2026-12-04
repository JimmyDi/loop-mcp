import os
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit


@dataclass(frozen=True)
class ImageServiceConfig:
    base_url: str
    workflow_path: Path
    flux_workflow_path: Path
    model_kind: str
    checkpoint_name: str
    flux_diffusion_model: str
    flux_clip_l: str
    flux_t5xxl: str
    flux_vae: str
    timeout_seconds: float


def load_image_service_config() -> ImageServiceConfig:
    workflows = Path(__file__).resolve().parents[2] / "workflows"
    env = os.environ
    base_url = env.get("COMFYUI_BASE_URL", "http://127.0.0.1:8188").rstrip("/")
    url = urlsplit(base_url)
    if url.scheme not in {"http", "https"} or not url.hostname or url.username or url.password or url.query or url.fragment:
        raise ValueError("COMFYUI_BASE_URL must be an HTTP(S) URL without credentials or a query")
    model_kind = env.get("COMFYUI_MODEL_KIND", "checkpoint")
    if model_kind not in {"checkpoint", "flux"}:
        raise ValueError("COMFYUI_MODEL_KIND must be checkpoint or flux")
    return ImageServiceConfig(
        base_url=base_url,
        workflow_path=Path(env.get("COMFYUI_WORKFLOW_PATH", workflows / "sd15-text-to-image.json")).expanduser(),
        flux_workflow_path=Path(env.get("COMFYUI_FLUX_WORKFLOW_PATH", workflows / "flux-schnell-text-to-image.json")).expanduser(),
        model_kind=model_kind,
        checkpoint_name=env.get("COMFYUI_CHECKPOINT", "RealVisXL_V5.0_fp16.safetensors"),
        flux_diffusion_model=env.get("COMFYUI_FLUX_DIFFUSION_MODEL", "flux1-schnell-fp8.safetensors"),
        flux_clip_l=env.get("COMFYUI_FLUX_CLIP_L", "clip_l.safetensors"),
        flux_t5xxl=env.get("COMFYUI_FLUX_T5XXL", "t5xxl_fp8_e4m3fn.safetensors"),
        flux_vae=env.get("COMFYUI_FLUX_VAE", "ae.safetensors"),
        timeout_seconds=5,
    )
