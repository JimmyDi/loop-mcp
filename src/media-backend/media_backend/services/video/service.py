import json
import os
import signal
import subprocess
import time
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock, Thread
from uuid import uuid4

from PIL import UnidentifiedImageError


MAX_RETAINED_JOBS = 256
TERMINAL_STATUSES = {"succeeded", "failed", "cancelled"}


from .ffmpeg_utils import (
    InvalidQuizAsset,
    VideoServiceError,
    ffmpeg_path as _ffmpeg_path,
    probe_audio_duration as _probe_audio_duration,
    timeline_durations as _timeline_durations,
    video_filter as _video_filter,
    vtt_timestamp as _vtt_timestamp,
    write_vtt as _write_vtt,
)
from .validation import ValidationError


def _close_process_streams(process) -> None:
    for stream in (process.stdout, process.stderr):
        close = getattr(stream, "close", None)
        if close:
            close()


class JobCancelled(Exception):
    pass


class VideoService:
    def __init__(self):
        self._jobs = {}
        self._lock = Lock()

    def health(self) -> dict:
        try:
            ffmpeg = _ffmpeg_path()
            result = subprocess.run(
                [ffmpeg, "-version"],
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )
            first_line = result.stdout.splitlines()[0] if result.stdout else ""
            return {"ok": result.returncode == 0, "backend": "ffmpeg", "version": first_line}
        except Exception as error:
            return {"ok": False, "backend": "ffmpeg", "error": str(error)}

    def vocabulary_quiz_pdf(self, params: dict) -> dict:
        from .templates.vocabulary_quiz import create_vocabulary_quiz_pdf

        if params.get("template") != "vocabulary_quiz":
            raise ValidationError("template must be vocabulary_quiz")
        return {"files": [create_vocabulary_quiz_pdf(params)]}

    def _submit(self, worker, params: dict, **details) -> dict:
        job_id = uuid4().hex
        with self._lock:
            self._prune_jobs_locked()
            self._jobs[job_id] = {
                "status": "queued", "files": [], "process": None,
                "created_at": time.time(), "stage": "prepare", **details,
            }
        Thread(target=self._run_job, args=(job_id, worker, params), daemon=True).start()
        return {"job_id": job_id, "status": "queued"}

    def submit_template(self, params: dict) -> dict:
        return self._submit(self._run_template, params, ffmpeg=_ffmpeg_path())

    def submit_pdf(self, params: dict) -> dict:
        return self._submit(self._run_pdf, params)

    def _check_cancellation(self, job_id: str) -> None:
        with self._lock:
            if self._jobs[job_id].get("cancellation_requested"):
                raise JobCancelled()

    def _run_job(self, job_id: str, worker, params: dict) -> None:
        try:
            self._check_cancellation(job_id)
            with self._lock:
                self._jobs[job_id]["status"] = "running"
            worker(job_id, params)
        except Exception as error:
            with self._lock:
                job = self._jobs[job_id]
                if not job.get("cancellation_requested"):
                    stage = job["stage"]
                    if isinstance(error, PermissionError):
                        code, stage = "output_unwritable", "write"
                    elif isinstance(error, (UnidentifiedImageError, InvalidQuizAsset)):
                        code = "invalid_asset"
                    else:
                        code = "render_failed"
                    job.update(status="failed", error_code=code, stage=stage, finished_at=time.time())
        finally:
            with self._lock:
                job = self._jobs[job_id]
                if job.get("cancellation_requested"):
                    job.update(status="cancelled", process=None, finished_at=time.time())

    def _run_template(self, job_id: str, params: dict) -> None:
        from .templates.vocabulary_quiz import prepare_vocabulary_quiz

        generic, cleanup = prepare_vocabulary_quiz(
            self._jobs[job_id]["ffmpeg"], params, lambda: self._check_cancellation(job_id),
        )
        try:
            with self._lock:
                self._jobs[job_id]["stage"] = "render"
            self._run(job_id, generic)
        finally:
            for path in cleanup:
                shutil.rmtree(path, ignore_errors=True)

    def _run_pdf(self, job_id: str, params: dict) -> None:
        from .templates.vocabulary_quiz import create_vocabulary_quiz_pdf

        destination = Path(params["output_directory"])
        with TemporaryDirectory(dir=destination) as staging:
            with self._lock:
                self._jobs[job_id]["stage"] = "render"
            file = create_vocabulary_quiz_pdf(
                {**params, "output_directory": staging}, lambda: self._check_cancellation(job_id),
            )
            with self._lock:
                job = self._jobs[job_id]
                if job.get("cancellation_requested"):
                    return
                os.replace(Path(staging) / file["path"], destination / file["path"])
                job.update(status="succeeded", files=[file], finished_at=time.time())

    def _run(self, job_id: str, params: dict) -> None:
        output_directory = Path(params["output_directory"])
        output_directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        target = output_directory / "video.mp4"
        temporary = output_directory / ".video.mp4.partial"
        subtitle = output_directory / "subtitles.vtt"
        process = None
        try:
            with self._lock:
                if self._jobs[job_id].get("cancellation_requested"):
                    return
            ffmpeg = self._jobs[job_id]["ffmpeg"]
            audio_duration = (
                _probe_audio_duration(ffmpeg, params["audio_path"])
                if params["audio_path"]
                else None
            )
            requested = params["image_durations_seconds"]
            total_duration = audio_duration or (sum(requested) if requested else 5 * len(params["image_paths"]))
            if total_duration > 3600:
                raise VideoServiceError("Video duration must not exceed one hour")
            weights = requested or [1.0] * len(params["image_paths"])
            transition = (
                min(
                    params["transition_seconds"],
                    total_duration / (2 * len(params["image_paths"])),
                    total_duration * min(weights) / (2 * sum(weights)),
                )
                if params["transition"] == "fade" and len(params["image_paths"]) > 1
                else 0
            )
            durations = _timeline_durations(params, total_duration, transition)
            filter_graph, video_output = _video_filter(params, durations, transition)
            command = [ffmpeg, "-hide_banner", "-nostdin", "-y"]
            for index, image_path in enumerate(params["image_paths"]):
                input_duration = durations[index]
                command.extend(
                    [
                        "-loop",
                        "1",
                        "-framerate",
                        str(params["fps"]),
                        "-t",
                        f"{input_duration:.3f}",
                        "-i",
                        image_path,
                    ]
                )
            audio_index = None
            if params["audio_path"]:
                audio_index = len(params["image_paths"])
                command.extend(["-i", params["audio_path"]])
            subtitle_index = None
            if params["subtitles"]:
                _write_vtt(subtitle, params["subtitles"], total_duration)
                subtitle_index = len(params["image_paths"]) + (1 if audio_index is not None else 0)
                command.extend(["-i", str(subtitle)])
            with self._lock:
                if self._jobs[job_id].get("cancellation_requested"):
                    return
            command.extend(["-filter_complex", filter_graph, "-map", video_output])
            if audio_index is not None:
                command.extend(["-map", f"{audio_index}:a:0", "-c:a", "aac", "-b:a", "192k", "-ar", "48000"])
            if subtitle_index is not None:
                command.extend(
                    [
                        "-map",
                        f"{subtitle_index}:s:0",
                        "-c:s",
                        "mov_text",
                        "-metadata:s:s:0",
                        f"language={params['subtitle_language']}",
                    ]
                )
            command.extend(
                [
                    "-c:v",
                    "libx264",
                    "-preset",
                    "medium",
                    "-crf",
                    "20",
                    "-pix_fmt",
                    "yuv420p",
                    "-r",
                    str(params["fps"]),
                    "-t",
                    f"{total_duration:.3f}",
                    "-movflags",
                    "+faststart",
                    "-progress",
                    "pipe:1",
                    "-nostats",
                    "-f",
                    "mp4",
                    str(temporary),
                ]
            )
            process = subprocess.Popen(
                command,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                text=True,
                start_new_session=os.name != "nt",
                creationflags=subprocess.CREATE_NEW_PROCESS_GROUP if os.name == "nt" else 0,
            )
            with self._lock:
                job = self._jobs[job_id]
                if job.get("cancellation_requested"):
                    self._terminate_process(process)
                    return
                job.update(status="running", process=process, duration_seconds=total_duration)
            stderr_lines = []

            def drain_stderr():
                if not process.stderr:
                    return
                for line in process.stderr:
                    stderr_lines.append(line.rstrip())
                    if len(stderr_lines) > 100:
                        del stderr_lines[:50]

            stderr_thread = Thread(target=drain_stderr, daemon=True)
            stderr_thread.start()
            while process.poll() is None:
                line = process.stdout.readline() if process.stdout else ""
                if not line:
                    time.sleep(0.02)
                    continue
                key, _, value = line.strip().partition("=")
                # FFmpeg's historical out_time_ms key is also expressed in microseconds.
                if key == "out_time_us":
                    try:
                        current = min(total_duration, max(0, float(value) / 1_000_000))
                    except ValueError:
                        continue
                    with self._lock:
                        if not self._jobs[job_id].get("cancellation_requested"):
                            self._jobs[job_id]["out_time_seconds"] = current
            stderr_thread.join(timeout=2)
            _close_process_streams(process)
            with self._lock:
                cancelled = self._jobs[job_id].get("cancellation_requested")
            if cancelled:
                return
            if process.returncode != 0 or not temporary.is_file():
                details = " | ".join(stderr_lines[-20:])
                for path in [*params["image_paths"], params.get("audio_path"), str(output_directory)]:
                    if path:
                        details = details.replace(str(path), "<media>")
                raise VideoServiceError("FFmpeg failed" + (f": {details}" if details else ""))
            files = [
                {"path": target.name, "mime_type": "video/mp4", "size_bytes": temporary.stat().st_size}
            ]
            if subtitle.is_file():
                files.append(
                    {"path": subtitle.name, "mime_type": "text/vtt", "size_bytes": subtitle.stat().st_size}
                )
            with self._lock:
                if self._jobs[job_id].get("cancellation_requested"):
                    return
                os.replace(temporary, target)
                self._jobs[job_id].update(
                    status="succeeded",
                    files=files,
                    process=None,
                    out_time_seconds=total_duration,
                    finished_at=time.time(),
                )
        finally:
            if process:
                if process.poll() is None:
                    self._terminate_process(process)
                _close_process_streams(process)
            temporary.unlink(missing_ok=True)
            with self._lock:
                succeeded = self._jobs[job_id]["status"] == "succeeded"
            if not succeeded:
                subtitle.unlink(missing_ok=True)

    @staticmethod
    def _terminate_process(process) -> None:
        if process.poll() is not None:
            return
        try:
            if os.name == "nt":
                process.terminate()
            else:
                os.killpg(process.pid, signal.SIGTERM)
            process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            if os.name == "nt":
                process.kill()
            else:
                os.killpg(process.pid, signal.SIGKILL)
            process.wait(timeout=3)
        except ProcessLookupError:
            pass

    def _prune_jobs_locked(self) -> None:
        overflow = len(self._jobs) - MAX_RETAINED_JOBS + 1
        if overflow <= 0:
            return
        terminal = sorted(
            (
                (job.get("finished_at", job.get("created_at", 0)), job_id)
                for job_id, job in self._jobs.items()
                if job.get("status") in TERMINAL_STATUSES
            ),
            key=lambda item: item[0],
        )
        for _, job_id in terminal[:overflow]:
            self._jobs.pop(job_id, None)

    def get_job(self, job_id: str) -> dict:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return {"job_id": job_id, "status": "not_found", "files": []}
            return {
                "job_id": job_id,
                **{key: value for key, value in job.items() if key not in {"process", "ffmpeg"}},
            }

    def stream_job(self, job_id: str, poll_interval: float = 0.1, heartbeat_interval: float = 15.0):
        previous = None
        last_event = time.monotonic()
        while True:
            result = self.get_job(job_id)
            snapshot = json.dumps(result, separators=(",", ":"))
            now = time.monotonic()
            if snapshot != previous:
                yield f"event: status\ndata: {snapshot}\n\n"
                previous, last_event = snapshot, now
            elif now - last_event >= heartbeat_interval:
                yield ": keep-alive\n\n"
                last_event = now
            if result["status"] in {"succeeded", "failed", "cancelled", "not_found"}:
                return
            time.sleep(poll_interval)

    def cancel(self, job_id: str) -> bool:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job or job["status"] in {"succeeded", "failed", "cancelled"}:
                return False
            job["cancellation_requested"] = True
            process = job.get("process")
        if process and process.poll() is None:
            self._terminate_process(process)
        return True


    def shutdown(self) -> None:
        with self._lock:
            active = [
                job_id for job_id, job in self._jobs.items()
                if job["status"] not in TERMINAL_STATUSES
            ]
        for job_id in active:
            self.cancel(job_id)


video_service = VideoService()
