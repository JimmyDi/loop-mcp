import math
from pathlib import Path
from secrets import randbits


class ValidationError(ValueError):
    pass


def _number(value, name: str, minimum: float, maximum: float, default):
    if value is None:
        return default
    if not isinstance(value, (int, float)) or isinstance(value, bool):
        raise ValidationError(f"{name} must be a number")
    if not math.isfinite(value) or value < minimum or value > maximum:
        raise ValidationError(f"{name} must be between {minimum} and {maximum}")
    return value


def parse_image_request(value) -> dict:
    if not isinstance(value, dict):
        raise ValidationError("Request body must be a JSON object")
    prompt = value.get("prompt")
    if not isinstance(prompt, str) or not prompt.strip():
        raise ValidationError("prompt must be a non-empty string")

    negative_prompt = value.get("negative_prompt", "")
    if not isinstance(negative_prompt, str):
        raise ValidationError("negative_prompt must be a string")

    width = int(_number(value.get("width"), "width", 256, 2048, 512))
    height = int(_number(value.get("height"), "height", 256, 2048, 512))
    if width % 8 or height % 8:
        raise ValidationError("width and height must be divisible by 8")
    output_directory = value.get("output_directory")
    if not isinstance(output_directory, str) or not Path(output_directory).is_absolute():
        raise ValidationError("output_directory must be an absolute path")
    output_path = Path(output_directory).resolve()
    if ".sedona" not in output_path.parts or "artifacts" not in output_path.parts:
        raise ValidationError("output_directory must be inside a .sedona/artifacts directory")
    if not isinstance(value.get("transparent_background", False), bool):
        raise ValidationError("transparent_background must be a boolean")
    style_preset = value.get("style_preset")
    if style_preset is None:
        style_preset = "cutout" if value.get("transparent_background", False) else "raw"
    if style_preset not in {"raw", "cutout", "scene"}:
        raise ValidationError("style_preset must be raw, cutout, or scene")

    return {
        "prompt": prompt.strip(),
        "negative_prompt": negative_prompt.strip(),
        "seed": int(_number(value.get("seed"), "seed", 0, 2**63 - 1, randbits(63))),
        "width": width,
        "height": height,
        "steps": int(_number(value.get("steps"), "steps", 1, 100, 24)),
        "steps_provided": value.get("steps") is not None,
        "cfg": float(_number(value.get("cfg"), "cfg", 1, 30, 6.0)),
        "cfg_provided": value.get("cfg") is not None,
        "output_directory": str(output_path),
        "transparent_background": value.get("transparent_background", False),
        "style_preset": style_preset,
    }
