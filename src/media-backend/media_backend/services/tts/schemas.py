from pathlib import Path
import re


class ValidationError(ValueError):
    pass


def parse_tts_request(value) -> dict:
    if not isinstance(value, dict):
        raise ValidationError("Request must be a JSON object")
    text = value.get("text")
    if not isinstance(text, str) or not text.strip():
        raise ValidationError("text must be a non-empty string")
    if len(text) > 10000:
        raise ValidationError("text must not exceed 10000 characters")
    voice = value.get("voice", "zh-CN-XiaoxiaoNeural")
    if not isinstance(voice, str) or not voice.strip() or len(voice) > 100:
        raise ValidationError("voice must be a non-empty string")
    output_directory = value.get("output_directory")
    if not isinstance(output_directory, str) or not Path(output_directory).is_absolute():
        raise ValidationError("output_directory must be an absolute path")
    result = {"text": text.strip(), "voice": voice.strip(), "output_directory": output_directory}
    settings = (("rate", "+0%", r"^[+-]\d+%$"), ("pitch", "+0Hz", r"^[+-]\d+Hz$"), ("volume", "+0%", r"^[+-]\d+%$"))
    for key, default, pattern in settings:
        setting = value.get(key, default)
        if not isinstance(setting, str) or not re.fullmatch(pattern, setting):
            raise ValidationError(f"{key} has an invalid format")
        result[key] = setting
    return result
