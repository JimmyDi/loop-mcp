import asyncio
import json
import os
import time
from pathlib import Path
from threading import Lock, Thread
from uuid import uuid4


class TtsService:
    def __init__(self):
        self._jobs = {}
        self._lock = Lock()

    def submit(self, params: dict) -> dict:
        job_id = uuid4().hex
        with self._lock:
            self._jobs[job_id] = {"status": "queued", "files": [], "error": None}
        Thread(target=self._run, args=(job_id, params), daemon=True).start()
        return {"job_id": job_id, "status": "queued"}

    def _run(self, job_id: str, params: dict) -> None:
        temporary = None
        try:
            import edge_tts

            with self._lock:
                if self._jobs[job_id]["status"] == "cancelled":
                    return
                self._jobs[job_id]["status"] = "running"
            output_directory = Path(params["output_directory"])
            output_directory.mkdir(parents=True, exist_ok=True, mode=0o700)
            target = output_directory / "speech.mp3"
            temporary = output_directory / ".speech.mp3.partial"
            communicate = edge_tts.Communicate(
                params["text"],
                params["voice"],
                rate=params["rate"],
                pitch=params["pitch"],
                volume=params["volume"],
                boundary="SentenceBoundary",
            )
            sentence_timings = asyncio.run(self._save_with_sentence_timings(job_id, communicate, temporary))
            with self._lock:
                if self._jobs[job_id]["status"] == "cancelled":
                    return
                size = temporary.stat().st_size
                if size == 0:
                    raise RuntimeError("Edge TTS returned no audio")
                os.replace(temporary, target)
                self._jobs[job_id].update(
                    status="succeeded",
                    files=[{"path": target.name, "mime_type": "audio/mpeg", "size_bytes": size}],
                    sentence_timings=sentence_timings,
                )
        except Exception as error:
            with self._lock:
                if self._jobs[job_id]["status"] != "cancelled":
                    self._jobs[job_id].update(
                        status="failed", error_code="output_unwritable" if isinstance(error, PermissionError) else "generation_failed",
                        stage="write" if isinstance(error, PermissionError) else "generate",
                    )
        finally:
            if temporary is not None:
                temporary.unlink(missing_ok=True)

    async def _save_with_sentence_timings(self, job_id: str, communicate, target: Path) -> list[dict]:
        timings = []
        with target.open("wb") as output:
            async for chunk in communicate.stream():
                with self._lock:
                    if self._jobs[job_id]["status"] == "cancelled":
                        break
                if chunk["type"] == "audio":
                    output.write(chunk["data"])
                    continue
                if chunk["type"] != "SentenceBoundary":
                    continue
                start = max(0.0, float(chunk.get("offset", 0)) / 10_000_000)
                duration = max(0.0, float(chunk.get("duration", 0)) / 10_000_000)
                text = str(chunk.get("text", "")).strip()
                if duration > 0:
                    timings.append(
                        {
                            "startSeconds": start,
                            "endSeconds": start + duration,
                            "durationSeconds": duration,
                            "text": text,
                        }
                    )
        return timings

    def get_job(self, job_id: str) -> dict:
        with self._lock:
            job = self._jobs.get(job_id)
            if not job:
                return {"job_id": job_id, "status": "not_found", "files": []}
            return {"job_id": job_id, **job}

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
            job["status"] = "cancelled"
            return True


tts_service = TtsService()
