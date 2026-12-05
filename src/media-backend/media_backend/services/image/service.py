import json
import os
import re
import time
from collections import deque
from io import BytesIO
from pathlib import Path
from threading import Lock
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen
from uuid import uuid4
from PIL import Image, ImageChops, ImageFilter

from .config import load_image_service_config


class ImageServiceError(RuntimeError):
    pass


class ImageReadinessError(ImageServiceError):
    def __init__(self, code: str, message: str, missing_models=()):
        super().__init__(message)
        self.code = code
        self.missing_models = missing_models

    def details(self) -> dict:
        return {
            "code": self.code, "message": str(self),
            **({"missing_models": self.missing_models} if self.missing_models else {}),
        }


TRANSPARENT_BACKGROUND_STYLE_PROMPT = (
    "commercial product photo cutout of the requested object or food subject, "
    "one single centered subject, full subject visible, accurate recognizable shape, "
    "complete uncut subject with all thin edges and contours intact, opaque subject, "
    "crisp visible silhouette, "
    "natural color and texture, subject fills 80 to 90 percent of the image by its longest dimension, "
    "large prominent close-up subject, minimal empty space, clearly visible even for pale or low-contrast objects, "
    "pale or white subjects have distinct edges, gentle contrast, and visible texture against the white background, "
    "solid pure white #ffffff background, no tabletop, no surface, no horizon line, "
    "no photographic backdrop, no drop shadow, no props, no pattern"
)

TRANSPARENT_BACKGROUND_NEGATIVE_PROMPT = (
    "repeating pattern, tiled pattern, collage, multiple subjects, duplicate objects, extra objects, "
    "object collection, object arrangement, top-down flat lay, overhead view, utensils, "
    "props, scattered ingredients, detached fragments, loose pieces, separated parts, "
    "floating pieces, tabletop, counter, cutting board, napkin, fabric, "
    "wood grain, gray background, colored background, gradient background, horizon line, "
    "speckled background, noisy background, textured background, large empty space, tiny subject, "
    "small subject, distant subject, zoomed out subject, pale object blending into background, faded subject, transparent subject, low opacity subject, "
    "washed out edges, missing parts, incomplete object, partial object, text, label, watermark, "
    "border, frame, cropped subject, out of frame"
)

SCENE_STYLE_PROMPT = (
    "realistic photography, one clear main subject, answer subject fills 55 to 70 percent of the image, "
    "complete subject visible, accurate recognizable shape, natural color and texture, "
    "include only sentence-essential context objects or setting, clear visible relationship between subject and context, "
    "only one instance of the answer subject unless the sentence explicitly asks for multiple, "
    "background context must not contain another same-category object that could be mistaken for the answer, "
    "physically plausible anatomy, pose, object structure, mechanics, scale, contact points, support, and perspective, "
    "human or animal actions use a simple readable teaching pose with visible head, torso, limbs, joints, hands, feet, and contact points, "
    "avoid extreme twisting, contortion, self-occlusion, or ambiguous limb overlap unless explicitly requested, "
    "people or animals interacting with objects, furniture, machines, vehicles, or sports equipment align naturally with them, "
    "directional equipment, vehicles, seats, paths, screens, controls, openings, handles, and working surfaces have consistent front-back orientation, "
    "people face and move in the correct functional direction for the object, path, or activity, "
    "vehicle, building, furniture, appliance, machine, and device parts stay in their real-world mounting location on the correct parent surface, with correct inside-outside boundary, scale, attachment points, and surrounding structure, "
    "when an action involves an exterior part from an interior viewpoint, keep that part outside the vehicle, room, appliance, or device and visible through the correct window, opening, doorway, or exterior edge instead of moving the part indoors, "
    "for any requested direction, reversal, upside-down, inside-out, backward, left-right, front-back, wrong-way, or abnormal wearable or object state, separately preserve the camera viewpoint, subject or body orientation, and target item's orientation or functional surface direction, "
    "keep the person, body part, animal, or scene in a readable teaching view while only the target item carries the reversed or directional state, "
    "do not rotate the whole subject or move the camera behind it to show the target state, "
    "held or used objects make direct physical contact with the correct hands, fingers, palms, feet, or support points, "
    "fingers naturally wrap around handles, grips, straps, or usable contact surfaces without gaps, "
    "visible digits or small appendages emerge from the correct anatomical joints on the same parent limb, share a consistent facing direction with that limb, and bend only at natural joints, "
    "for wearable objects on body parts, the body part continues naturally into the opening and is visibly inside the wearable object, "
    "the wearable object's functional contact surface faces the target object and makes direct contact in the action's functional direction, "
    "match the requested object count exactly, each handheld or paired object is one coherent complete object with correct topology and attachments, "
    "machines, furniture, vehicles, and exercise equipment are intact functional structures with connected supports, controls, handles, bases, and working surfaces, "
    "sharp focus on the answer subject and any sentence-essential interaction object, readable edges and fine details, "
    "clean uncluttered composition, three-quarter front view, natural background blur, professional lighting, no text"
)

SCENE_NEGATIVE_PROMPT = (
    "repeating pattern, tiled pattern, collage, multiple main subjects, duplicate subjects, object collection, "
    "second instance of the answer subject, duplicate answer object, extra same-category object in background, competing background object, "
    "isolated subject, cutout, plain background, empty background, tiny subject, distant subject, "
    "excessive empty space, top-down flat lay unless requested, "
    "random unrelated objects, props that compete with the answer, unclear relationship, hidden context object, "
    "impossible anatomy, distorted limbs, floating body parts, unsupported pose, incorrect contact between subject and object, "
    "missing limbs, hidden limbs, extra limbs, twisted joints, impossible bend, contorted pose, self-occluded body, ambiguous limb overlap, "
    "reversed use direction, facing the wrong way on equipment or path, moving backward unintentionally, inconsistent front-back orientation, "
    "part in the wrong physical location, exterior part inside the interior, interior part outside the exterior, wrong inside-outside boundary, wrong mounting surface, impossible attachment point, component moved indoors to show it, component floating through a window or wall, "
    "rear view, back view, subject facing away, body turned around, camera behind the subject, whole scene reversed, target state shown only by rotating the entire subject, wrong viewpoint, face hidden when front view is needed, "
    "object not actually held, object passing through hand, object floating near hand, hands missing the handle or grip, "
    "digit or small appendage bent backward against limb direction, flipped appendage, ring-shaped appendage, detached digit, floating tip, extra digit segment, fused digits, "
    "empty wearable object, body part missing from wearable object, limb not entering wearable opening, disconnected joint at wearable opening, wearable object floating near target, wearable object sideways or backward relative to target, functional contact surface not touching target, contact made with the wrong surface, "
    "warped object structure, impossible machinery, broken perspective, incorrect scale, "
    "extra duplicated objects, cloned equipment, fused objects, extra handles, extra heads, mismatched paired objects, partial duplicate object, "
    "disconnected machine parts, detached controls, detached supports, detached handles, broken frame, impossible working surface, "
    "soft main subject, blurry answer subject, blurred interaction object, deformed subject, unappetizing texture, text, label, watermark, border, frame, cropped subject"
)

PROMPT_POLICY_PATH_ENV = "COMFYUI_PROMPT_POLICY_PATH"


def _append_prompt_clause(prompt: str, clause: str) -> str:
    return f"{prompt.rstrip(' ,')}, {clause}"


def _merge_negative_prompt(negative_prompt: str, defaults: str) -> str:
    negative_prompt = negative_prompt.strip()
    return f"{negative_prompt}, {defaults}" if negative_prompt else defaults


def _load_prompt_policy(style_preset: str) -> tuple[str, str]:
    defaults = {
        "cutout": (TRANSPARENT_BACKGROUND_STYLE_PROMPT, TRANSPARENT_BACKGROUND_NEGATIVE_PROMPT),
        "scene": (SCENE_STYLE_PROMPT, SCENE_NEGATIVE_PROMPT),
        "raw": ("", ""),
    }
    path = os.environ.get(PROMPT_POLICY_PATH_ENV, "").strip()
    if not path:
        return defaults[style_preset]
    try:
        value = json.loads(Path(path).expanduser().read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise ImageServiceError(f"Could not read image prompt policy: {error}") from error
    policy = value.get(style_preset) if isinstance(value, dict) else None
    if policy is None and style_preset == "cutout" and isinstance(value, dict):
        policy = value.get("transparent_background")
    if policy is None and style_preset == "raw":
        policy = {}
    if policy is None and isinstance(value, dict) and ("style_prompt" in value or "negative_prompt" in value):
        policy = value
    if not isinstance(policy, dict):
        raise ImageServiceError("Image prompt policy must be a JSON object")
    default_style, default_negative = defaults[style_preset]
    style_prompt = policy.get("style_prompt", default_style)
    negative_prompt = policy.get("negative_prompt", default_negative)
    if not isinstance(style_prompt, str):
        raise ImageServiceError("Image prompt policy style_prompt must be a string")
    if style_preset != "raw" and not style_prompt.strip():
        raise ImageServiceError("Image prompt policy style_prompt must be a non-empty string")
    if not isinstance(negative_prompt, str):
        raise ImageServiceError("Image prompt policy negative_prompt must be a string")
    return style_prompt.strip(), negative_prompt.strip()


class ComfyUiClient:
    def __init__(self):
        self.config = load_image_service_config()
        self._jobs = {}
        self._jobs_lock = Lock()

    def _json_request(self, path: str, payload=None):
        data = None if payload is None else json.dumps(payload).encode("utf-8")
        request = Request(
            f"{self.config.base_url}{path}",
            data=data,
            headers={"Content-Type": "application/json"} if data else {},
        )
        try:
            with urlopen(request, timeout=self.config.timeout_seconds) as response:
                content = response.read()
                return json.loads(content) if content else None
        except (HTTPError, URLError, TimeoutError, json.JSONDecodeError) as error:
            raise ImageServiceError(f"ComfyUI request failed: {error}") from error

    def _workflow_path(self) -> Path:
        return self.config.flux_workflow_path if self.config.model_kind == "flux" else self.config.workflow_path

    def _model_inputs(self) -> tuple[tuple[str, str, str, str], ...]:
        config = self.config
        if config.model_kind == "flux":
            return (
                ("4", "unet_name", "COMFYUI_FLUX_DIFFUSION_MODEL", config.flux_diffusion_model),
                ("10", "clip_name1", "COMFYUI_FLUX_CLIP_L", config.flux_clip_l),
                ("10", "clip_name2", "COMFYUI_FLUX_T5XXL", config.flux_t5xxl),
                ("11", "vae_name", "COMFYUI_FLUX_VAE", config.flux_vae),
            )
        return (("4", "ckpt_name", "COMFYUI_CHECKPOINT", config.checkpoint_name),)

    def _model_inventory(self, class_type: str) -> dict:
        try:
            reply = self._json_request("/object_info/" + quote(class_type, safe=""))
        except ImageServiceError as error:
            raise ImageReadinessError(
                "image_inventory_unavailable", "Could not query the ComfyUI model inventory.",
            ) from error
        node = reply.get(class_type) if isinstance(reply, dict) else None
        inputs = node.get("input") if isinstance(node, dict) else None
        if isinstance(inputs, dict):
            return {
                field: choices
                for group in (inputs.get("required"), inputs.get("optional"))
                if isinstance(group, dict)
                for field, choices in group.items()
            }
        return {}

    @staticmethod
    def _model_choices(inventory: dict, field: str) -> list:
        spec = inventory.get(field)
        if isinstance(spec, list) and spec:
            choices = spec[0]
            if choices == "COMBO" and len(spec) > 1 and isinstance(spec[1], dict):
                choices = spec[1].get("options")
            if isinstance(choices, list) and all(isinstance(item, str) for item in choices):
                return choices
        raise ImageReadinessError(
            "image_inventory_unavailable", "ComfyUI did not list models for a workflow loader.",
        )

    def _ready_workflow(self) -> dict:
        try:
            workflow = json.loads(self._workflow_path().read_text(encoding="utf-8"))
        except FileNotFoundError as error:
            raise ImageReadinessError("image_workflow_missing", "The selected ComfyUI workflow is missing.") from error
        except (OSError, ValueError) as error:
            raise ImageReadinessError("image_workflow_invalid", "The selected ComfyUI workflow is unreadable or invalid.") from error
        models = self._model_inputs()
        required_nodes = {"3", "4", "5", "6", "7", "9"} | {model[0] for model in models}
        if not isinstance(workflow, dict) or any(
            not isinstance(workflow.get(node), dict)
            or not isinstance(workflow[node].get("inputs"), dict)
            for node in required_nodes
        ) or any(
            not isinstance(workflow[node].get("class_type"), str) or not workflow[node]["class_type"]
            for node, _, _, _ in models
        ):
            raise ImageReadinessError("image_workflow_invalid", "The selected ComfyUI workflow is missing required loader or template nodes.")

        inventories = {}
        missing = []
        for node, field, setting, model in models:
            class_type = workflow[node]["class_type"]
            if class_type not in inventories:
                inventories[class_type] = self._model_inventory(class_type)
            if model not in self._model_choices(inventories[class_type], field):
                missing.append(setting)
            workflow[node]["inputs"][field] = model
        if missing:
            raise ImageReadinessError(
                "image_models_missing", "The configured models are missing from ComfyUI.", missing,
            )
        return workflow

    def health(self) -> dict:
        try:
            self._ready_workflow()
        except ImageReadinessError as error:
            return {
                "ok": False, "backend": "comfyui",
                "workflow_available": error.code != "image_workflow_missing", **error.details(),
            }
        return {"ok": True, "backend": "comfyui", "workflow_available": True}

    def _apply_checkpoint_workflow(self, workflow: dict, params: dict) -> None:
        workflow["3"]["inputs"].update(
            seed=params["seed"], steps=params["steps"], cfg=params["cfg"]
        )
        workflow["5"]["inputs"].update(width=params["width"], height=params["height"])
        workflow["6"]["inputs"]["text"] = params["positive_prompt"]
        workflow["7"]["inputs"]["text"] = params["negative_prompt"]
        workflow["9"]["inputs"]["filename_prefix"] = f"loop-mcp-media/{uuid4().hex}"

    def _apply_flux_workflow(self, workflow: dict, params: dict) -> None:
        workflow["4"]["inputs"]["weight_dtype"] = "default"
        workflow["10"]["inputs"]["type"] = "flux"
        workflow["3"]["inputs"].update(
            seed=params["seed"],
            steps=max(1, min(params["steps"], 4))
            if params.get("steps_provided")
            else 4,
            cfg=1.0,
            sampler_name="euler",
            scheduler="simple",
        )
        workflow["5"]["inputs"].update(width=params["width"], height=params["height"])
        workflow["6"]["inputs"].update(
            clip_l=params["positive_prompt"],
            t5xxl=params["positive_prompt"],
            guidance=max(2.5, min(params["cfg"], 4.5))
            if params.get("cfg_provided")
            else 3.5,
        )
        workflow["7"]["inputs"].update(
            clip_l=params["negative_prompt"],
            t5xxl=params["negative_prompt"],
            guidance=1.0,
        )
        workflow["9"]["inputs"]["filename_prefix"] = f"loop-mcp-media/{uuid4().hex}"

    def submit(self, params: dict) -> dict:
        workflow = self._ready_workflow()
        style_preset = params.get(
            "style_preset",
            "cutout" if params.get("transparent_background") else "raw",
        )
        style_prompt, default_negative_prompt = _load_prompt_policy(style_preset)
        params["positive_prompt"] = (
            _append_prompt_clause(params["prompt"], style_prompt)
            if style_prompt else params["prompt"]
        )
        params["negative_prompt"] = _merge_negative_prompt(
            params["negative_prompt"], default_negative_prompt
        )
        if self.config.model_kind == "flux":
            self._apply_flux_workflow(workflow, params)
        else:
            self._apply_checkpoint_workflow(workflow, params)
        result = self._json_request("/prompt", {"prompt": workflow})
        prompt_id = result.get("prompt_id") if isinstance(result, dict) else None
        if not isinstance(prompt_id, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,100}", prompt_id):
            raise ImageServiceError("ComfyUI response did not include a valid prompt_id")
        with self._jobs_lock:
            self._jobs[prompt_id] = {
                "output_directory": params["output_directory"],
                "status": "queued",
                "files": [],
                "transparent_background": params.get("transparent_background", False),
                "lock": Lock(),
            }
        public_params = {
            key: value
            for key, value in params.items()
            if key
            not in {
                "output_directory",
                "positive_prompt",
                "steps_provided",
                "cfg_provided",
            }
        }
        return {"job_id": prompt_id, "status": "queued", "parameters": public_params}

    def _save_image(self, job_id: str, image: dict, index: int) -> dict:
        with self._jobs_lock:
            job = self._jobs.get(job_id)
        if not job:
            raise ImageServiceError("Image job is not managed by this service")
        query = urlencode(
            {
                "filename": image["filename"],
                "subfolder": image.get("subfolder", ""),
                "type": image.get("type", "output"),
            }
        )
        try:
            with urlopen(
                f"{self.config.base_url}/view?{query}", timeout=self.config.timeout_seconds
            ) as response:
                content = response.read()
        except (HTTPError, URLError, TimeoutError) as error:
            raise ImageServiceError(f"Could not read generated image: {error}") from error
        output_directory = Path(job["output_directory"])
        output_directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        name = "image.png" if index == 0 else f"image-{index + 1}.png"
        target = output_directory / name
        temporary = output_directory / f".{name}.partial"
        if job.get("transparent_background"):
            content = self._remove_connected_background(content)
        temporary.write_bytes(content)
        os.replace(temporary, target)
        return {"path": name, "mime_type": "image/png", "size_bytes": len(content)}

    @staticmethod
    def _remove_connected_background(content: bytes) -> bytes:
        """Remove only border-connected near-background pixels and preserve interior whites."""
        try:
            image = Image.open(BytesIO(content)).convert("RGBA")
            rgb = image.convert("RGB")
            width, height = rgb.size
            corners = [rgb.getpixel((0, 0)), rgb.getpixel((width - 1, 0)), rgb.getpixel((0, height - 1)), rgb.getpixel((width - 1, height - 1))]
            background = tuple(sorted(channel[index] for channel in corners)[len(corners) // 2] for index in range(3))
            pixels = rgb.load(); visited = bytearray(width * height); stack = deque()
            background_luma = sum(background) / 3
            if background_luma >= 220:
                threshold = 44
                fade_start = 28
                hard_background_distance = 22
                preserve_saturation = 12
            elif background_luma >= 160:
                threshold = 84
                fade_start = 64
                hard_background_distance = 22
                preserve_saturation = 24
            else:
                threshold = 48
                fade_start = 24
                hard_background_distance = 14
                preserve_saturation = 24

            def color_distance(color):
                return sum((color[index] - background[index]) ** 2 for index in range(3)) ** 0.5

            def color_saturation(color):
                return max(color) - min(color)

            def is_background_like(color, distance):
                if distance <= hard_background_distance:
                    return True
                if color_saturation(color) > preserve_saturation:
                    return False
                return distance <= threshold

            def fragmented_low_contrast_cutout_risk():
                visible = 0
                ambiguous_removed = 0
                mask_pixels = mask.load()
                total = width * height
                for yy in range(height):
                    for xx in range(width):
                        alpha_value = mask_pixels[xx, yy]
                        if alpha_value > 32:
                            visible += 1
                            continue
                        color = pixels[xx, yy]
                        distance = color_distance(color)
                        if 4 < distance <= threshold and color_saturation(color) <= preserve_saturation:
                            ambiguous_removed += 1
                return visible < total * 0.035 and ambiguous_removed > total * 0.12

            def original_png():
                output = BytesIO(); image.save(output, format="PNG", optimize=True)
                return output.getvalue()

            def enqueue(x, y):
                offset = y * width + x
                if not visited[offset]:
                    visited[offset] = 1
                    stack.append((x, y))
            for x in range(width): enqueue(x, 0); enqueue(x, height - 1)
            for y in range(height): enqueue(0, y); enqueue(width - 1, y)
            mask = Image.new("L", (width, height), 255); alpha = mask.load()
            while stack:
                x, y = stack.popleft(); color = pixels[x, y]
                distance = color_distance(color)
                if not is_background_like(color, distance): continue
                alpha[x, y] = max(0, min(255, int((distance - fade_start) / (threshold - fade_start) * 255)))
                if x: enqueue(x - 1, y)
                if x + 1 < width: enqueue(x + 1, y)
                if y: enqueue(x, y - 1)
                if y + 1 < height: enqueue(x, y + 1)
            mask = mask.filter(ImageFilter.GaussianBlur(0.7))
            blurred_alpha = mask.load()
            for y in range(height):
                for x in range(width):
                    color = pixels[x, y]
                    if not is_background_like(color, color_distance(color)):
                        blurred_alpha[x, y] = 255
            alpha_min, alpha_max = mask.getextrema()
            if alpha_min >= 250: raise ImageServiceError("Transparent background extraction found no removable background")
            if alpha_max <= 16: raise ImageServiceError("Transparent background extraction removed the entire image")
            if fragmented_low_contrast_cutout_risk():
                return original_png()
            visible_pixels = sum(1 for value in mask.getdata() if value > 32)
            if visible_pixels < width * height * 0.035:
                raise ImageServiceError("Transparent background extraction removed too much foreground")
            foreground_bbox = mask.point(lambda value: 255 if value > 32 else 0).getbbox()
            if foreground_bbox:
                left, top, right, bottom = foreground_bbox
                bbox_area = max(1, (right - left) * (bottom - top))
                foreground_density = visible_pixels / bbox_area
                if foreground_density < 0.12 and visible_pixels < width * height * 0.12:
                    return original_png()
            image.putalpha(ImageChops.multiply(image.getchannel("A"), mask))
            output = BytesIO(); image.save(output, format="PNG", optimize=True)
            return output.getvalue()
        except ImageServiceError: raise
        except Exception as error: raise ImageServiceError(f"Could not create transparent PNG: {error}") from error

    def get_job(self, job_id: str) -> dict:
        with self._jobs_lock:
            job = self._jobs.get(job_id)
        if not job:
            return {"job_id": job_id, "status": "not_found", "files": []}
        with job["lock"]:
            if job["status"] in {"succeeded", "failed", "cancelled"}:
                return {"job_id": job_id, "status": job["status"], "files": job["files"],
                        **({"error_code": "generation_failed", "stage": "generate"} if job["status"] == "failed" else {})}
            history = self._json_request(f"/history/{job_id}")
            record = history.get(job_id) if isinstance(history, dict) else None
            if not isinstance(record, dict):
                return {"job_id": job_id, "status": "running", "files": []}
            status = record.get("status", {})
            if isinstance(status, dict) and status.get("status_str") == "error":
                with self._jobs_lock:
                    job["status"] = "failed"
                return {"job_id": job_id, "status": "failed", "files": [], "error_code": "generation_failed", "stage": "generate"}

            images = []
            outputs = record.get("outputs", {})
            for node_output in outputs.values() if isinstance(outputs, dict) else []:
                for image in node_output.get("images", []) if isinstance(node_output, dict) else []:
                    if not isinstance(image, dict) or not isinstance(image.get("filename"), str):
                        continue
                    images.append(image)
            if not images:
                return {"job_id": job_id, "status": "running", "files": []}
            files = [self._save_image(job_id, image, index) for index, image in enumerate(images)]
            with self._jobs_lock:
                job["status"] = "succeeded"
                job["files"] = files
            return {"job_id": job_id, "status": "succeeded", "files": files}

    def stream_job(
        self, job_id: str, *, poll_interval: float = 1.0, heartbeat_interval: float = 15.0
    ):
        """Yield job snapshots as SSE events until the job becomes terminal."""
        last_status = None
        last_event_at = time.monotonic()
        while True:
            result = self.get_job(job_id)
            status = result["status"]
            now = time.monotonic()
            if status != last_status:
                yield f"event: status\ndata: {json.dumps(result, separators=(',', ':'))}\n\n"
                last_status = status
                last_event_at = now
            elif now - last_event_at >= heartbeat_interval:
                yield ": keep-alive\n\n"
                last_event_at = now
            if status in {"succeeded", "failed", "cancelled", "not_found"}:
                return
            time.sleep(poll_interval)

    def cancel(self, job_id: str) -> bool:
        with self._jobs_lock:
            job = self._jobs.get(job_id)
        if not job:
            return False
        with job["lock"]:
            if job["status"] in {"succeeded", "failed", "cancelled"}:
                return False
            queue = self._json_request("/queue")
            running = queue.get("queue_running", []) if isinstance(queue, dict) else []
            if any(isinstance(item, list) and len(item) > 1 and item[1] == job_id for item in running):
                # ComfyUI's interrupt can affect an unrelated running job on a shared provider.
                return False
            self._json_request("/queue", {"delete": [job_id]})
            job["status"] = "cancelled"
            return True


image_service = ComfyUiClient()
