import math
from pathlib import Path


class ValidationError(ValueError):
    pass


def absolute_file(value, name: str, extensions: set[str]) -> str:
    if not isinstance(value, str) or not value or "\0" in value:
        raise ValidationError(f"{name} must be a file path")
    path = Path(value)
    if not path.is_absolute() or not path.is_file():
        raise ValidationError(f"{name} must be an existing absolute file")
    if path.suffix.lower() not in extensions:
        raise ValidationError(f"{name} has an unsupported file type")
    return str(path.resolve())


def number(value, name: str, minimum: float, maximum: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValidationError(f"{name} must be a number")
    result = float(value)
    if not math.isfinite(result) or result < minimum or result > maximum:
        raise ValidationError(f"{name} must be between {minimum} and {maximum}")
    return result


def integer(value, name: str, minimum: int, maximum: int) -> int:
    result = number(value, name, minimum, maximum)
    if not result.is_integer():
        raise ValidationError(f"{name} must be an integer")
    return int(result)


def text(value, name: str, minimum: int = 1, maximum: int = 300) -> str:
    if not isinstance(value, str) or not value.strip() or len(value) > maximum:
        raise ValidationError(f"{name} must contain {minimum}-{maximum} characters")
    result = value.strip()
    if len(result) < minimum:
        raise ValidationError(f"{name} must contain {minimum}-{maximum} characters")
    return result


def artifacts_output_directory(value) -> str:
    if not isinstance(value, str) or not Path(value).is_absolute():
        raise ValidationError("output_directory must be an absolute path")
    output_path = Path(value).resolve()
    if ".sedona" not in output_path.parts or "artifacts" not in output_path.parts:
        raise ValidationError("output_directory must be inside a .sedona/artifacts directory")
    return str(output_path)
