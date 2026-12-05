import os
import re
import subprocess
from pathlib import Path


class VideoServiceError(RuntimeError):
    pass


class InvalidQuizAsset(VideoServiceError):
    pass


def ffmpeg_path() -> str:
    configured = os.environ.get("FFMPEG_PATH", "").strip()
    if configured:
        return configured
    try:
        import imageio_ffmpeg

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception as error:
        raise VideoServiceError(f"FFmpeg is unavailable: {error}") from error


def probe_media_duration(ffmpeg: str, media_path: str, label: str = "media") -> float:
    result = subprocess.run(
        [ffmpeg, "-hide_banner", "-i", media_path],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        text=True,
        timeout=60,
        check=False,
    )
    match = re.search(r"Duration: (\d+):(\d+):(\d+(?:\.\d+)?)", result.stderr)
    if not match:
        raise VideoServiceError(f"Could not determine {label} duration")
    hours, minutes, seconds = match.groups()
    duration = int(hours) * 3600 + int(minutes) * 60 + float(seconds)
    if duration <= 0 or duration > 3600:
        raise VideoServiceError(f"{label.capitalize()} duration is outside the supported range")
    return duration


def probe_audio_duration(ffmpeg: str, audio_path: str) -> float:
    return probe_media_duration(ffmpeg, audio_path, "audio")


def vtt_timestamp(value: float) -> str:
    milliseconds = max(0, round(value * 1000))
    hours, remainder = divmod(milliseconds, 3_600_000)
    minutes, remainder = divmod(remainder, 60_000)
    seconds, milliseconds = divmod(remainder, 1000)
    return f"{hours:02d}:{minutes:02d}:{seconds:02d}.{milliseconds:03d}"


def write_vtt(path: Path, cues: list[dict], duration: float) -> None:
    lines = ["WEBVTT", ""]
    automatic_duration = duration / len(cues) if cues and "start_seconds" not in cues[0] else None
    for index, cue in enumerate(cues, 1):
        start = cue.get("start_seconds", (index - 1) * automatic_duration if automatic_duration else 0)
        cue_end = cue.get("end_seconds", index * automatic_duration if automatic_duration else duration)
        if start >= duration:
            break
        end = min(cue_end, duration)
        if end <= start:
            continue
        text = re.sub(r"[\r\n]+", " ", cue["text"]).replace("-->", "--&gt;")
        lines.extend(
            [
                str(index),
                f"{vtt_timestamp(start)} --> {vtt_timestamp(end)}",
                text,
                "",
            ]
        )
    path.write_text("\n".join(lines), encoding="utf-8")


def timeline_durations(params: dict, total_duration: float, transition: float) -> list[float]:
    durations = params["image_durations_seconds"]
    if durations:
        scale = total_duration / sum(durations)
        return [item * scale for item in durations]
    return [total_duration / len(params["image_paths"])] * len(params["image_paths"])


def video_filter(params: dict, durations: list[float], transition: float) -> tuple[str, str]:
    width, height, fps = params["width"], params["height"], params["fps"]
    background = params["background_color"]
    filters = []
    use_fade = params["transition"] == "fade" and transition > 0 and len(durations) > 1
    for index, duration in enumerate(durations):
        fades = ""
        if use_fade and index > 0:
            fades += f",fade=t=in:st=0:d={transition:.3f}"
        if use_fade and index < len(durations) - 1:
            fades += f",fade=t=out:st={duration - transition:.3f}:d={transition:.3f}"
        filters.append(
            f"[{index}:v]scale={width}:{height}:force_original_aspect_ratio=decrease,"
            f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2:color=0x{background},"
            f"setsar=1,format=yuv420p,fps={fps},"
            f"tpad=stop_mode=clone:stop_duration={duration:.9f},"
            f"trim=duration={duration:.9f},setpts=PTS-STARTPTS{fades}[v{index}]"
        )
    if len(durations) == 1:
        return ";".join(filters), "[v0]"
    inputs = "".join(f"[v{index}]" for index in range(len(durations)))
    filters.append(f"{inputs}concat=n={len(durations)}:v=1:a=0[vout]")
    return ";".join(filters), "[vout]"
