import os
import shutil
import tempfile
import time
import unittest
import wave
from dataclasses import replace
from io import BytesIO
from pathlib import Path
from threading import Event
from unittest.mock import patch
from uuid import uuid4

from PIL import Image, ImageChops, ImageDraw

from media_backend import create_app
from media_backend.services.image.service import image_service
from media_backend.services.video.templates.vocabulary_quiz import _countdown_box, _frame


class MediaBackendTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name).resolve()
        self.shared = self.directory / "session-artifacts"
        self.shared.mkdir()
        with patch.dict(os.environ, {
            "LOOP_MCP_MEDIA_DIRECTORY": str(self.directory),
            "LOCAL_SERVICE_TOKEN": "test-backend-token",
            "LOOP_MCP_MEDIA_ARTIFACT_ROOT": str(self.shared),
        }):
            self.client = create_app().test_client()
        self.root = self.directory / "loop-mcp-media"
        self.headers = {"Authorization": "Bearer test-backend-token"}

    def allocate(self):
        path = self.root / str(uuid4())
        path.mkdir()
        return path

    def poll(self, path, expected="succeeded"):
        deadline = time.monotonic() + 60
        while time.monotonic() < deadline:
            response = self.client.get(path, headers=self.headers)
            self.assertEqual(response.status_code, 200)
            snapshot = response.get_json()
            if snapshot["status"] not in {"queued", "running"}:
                self.assertEqual(snapshot["status"], expected, snapshot)
                return snapshot
            time.sleep(0.1)
        self.fail("Media job did not finish in time")

    def test_authentication_and_storage_scope(self):
        self.assertEqual(self.client.get("/health/live").status_code, 401)
        health = self.client.get("/health/live", headers=self.headers)
        self.assertEqual(health.get_json()["service"], "loop-mcp-media-backend")
        rejected = self.client.post(
            "/v1/tts/jobs",
            headers=self.headers,
            json={"text": "Test", "output_directory": str(self.directory)},
        )
        self.assertEqual(rejected.status_code, 400)
        self.assertFalse((self.directory / "speech.mp3").exists())

    def test_image_job_materializes_comfyui_output(self):
        output = self.allocate()
        buffer = BytesIO()
        Image.new("RGB", (64, 64), "orange").save(buffer, format="PNG")
        image_bytes = buffer.getvalue()
        prompt_id = str(uuid4())

        def comfy_request(path, payload=None):
            if path == "/object_info/CheckpointLoaderSimple":
                return {"CheckpointLoaderSimple": {"input": {"required": {
                    "ckpt_name": [[image_service.config.checkpoint_name]],
                }}}}
            if path == "/prompt":
                self.assertEqual(payload["prompt"]["6"]["inputs"]["text"], "An orange")
                self.assertRegex(payload["prompt"]["9"]["inputs"]["filename_prefix"], r"^loop-mcp-media/[0-9a-f]{32}$")
                return {"prompt_id": prompt_id}
            self.assertEqual(path, f"/history/{prompt_id}")
            return {prompt_id: {"outputs": {"9": {"images": [{"filename": "test.png"}]}}}}

        with patch.object(image_service, "_json_request", side_effect=comfy_request), patch(
            "media_backend.services.image.service.urlopen", return_value=BytesIO(image_bytes)
        ):
            submit = self.client.post("/v1/image/jobs", headers=self.headers, json={
                "prompt": "An orange", "output_directory": str(output),
            })
            self.assertEqual(submit.status_code, 202, submit.get_json())
            result = self.poll(f"/v1/image/jobs/{prompt_id}")
            self.assertEqual(result["files"][0]["path"], "image.png")
            self.assertEqual((output / "image.png").read_bytes(), image_bytes)

    def test_flux_readiness_and_submission_use_selected_loader_models(self):
        output = self.allocate()
        config = replace(
            image_service.config, model_kind="flux", flux_diffusion_model="fixture-unet.safetensors",
            flux_clip_l="fixture-clip.safetensors", flux_t5xxl="fixture-t5.safetensors",
            flux_vae="fixture-vae.safetensors",
        )
        model_choices = {
            "UNETLoader": {"unet_name": [[config.flux_diffusion_model]]},
            "DualCLIPLoader": {
                "clip_name1": [[config.flux_clip_l]],
                "clip_name2": ["COMBO", {"options": [config.flux_t5xxl]}],
            },
            "VAELoader": {"vae_name": [[config.flux_vae]]},
        }
        prompt_id = str(uuid4())

        def comfy_request(path, payload=None):
            if path == "/prompt":
                prompt = payload["prompt"]
                self.assertEqual(prompt["4"]["inputs"]["unet_name"], config.flux_diffusion_model)
                self.assertEqual(prompt["10"]["inputs"]["clip_name1"], config.flux_clip_l)
                self.assertEqual(prompt["10"]["inputs"]["clip_name2"], config.flux_t5xxl)
                self.assertEqual(prompt["11"]["inputs"]["vae_name"], config.flux_vae)
                return {"prompt_id": prompt_id}
            name = path.removeprefix("/object_info/")
            return {name: {"input": {"required": model_choices[name]}}}

        with patch.object(image_service, "config", config), patch.object(
            image_service, "_json_request", side_effect=comfy_request,
        ) as provider:
            healthy = self.client.get("/v1/image/health", headers=self.headers)
            self.assertEqual(healthy.status_code, 200)
            self.assertTrue(healthy.get_json()["ok"])
            self.assertEqual(provider.call_count, 3)
            reply = self.client.post("/v1/image/jobs", headers=self.headers, json={
                "prompt": "A fixture orange", "output_directory": str(output),
            })
            self.assertEqual(reply.status_code, 202, reply.get_json())
            self.assertEqual(reply.get_json()["job_id"], prompt_id)
            self.assertEqual(provider.call_count, 7)

            model_choices["DualCLIPLoader"]["clip_name2"] = [[]]
            missing = self.client.get("/v1/image/health", headers=self.headers)
            self.assertEqual(missing.status_code, 503)
            self.assertEqual(missing.get_json()["missing_models"], ["COMFYUI_FLUX_T5XXL"])
            rejected = self.client.post("/v1/image/jobs", headers=self.headers, json={
                "prompt": "A fixture orange", "output_directory": str(self.allocate()),
            })
            self.assertEqual(rejected.status_code, 503)
            self.assertEqual(rejected.get_json()["error"]["code"], "image_models_missing")
            self.assertEqual(provider.call_count, 13)

    def test_checkpoint_preflight_distinguishes_empty_inventory_from_unavailable_metadata(self):
        config = replace(image_service.config, model_kind="checkpoint")
        with patch.object(image_service, "config", config), patch.object(
            image_service, "_json_request", side_effect=[
                {"CheckpointLoaderSimple": {"input": {"required": {"ckpt_name": [[]]}}}},
                {},
            ],
        ) as provider:
            missing = self.client.get("/v1/image/health", headers=self.headers).get_json()
            self.assertEqual(missing["code"], "image_models_missing")
            self.assertEqual(missing["missing_models"], ["COMFYUI_CHECKPOINT"])
            unavailable = self.client.get("/v1/image/health", headers=self.headers).get_json()
            self.assertEqual(unavailable["code"], "image_inventory_unavailable")
            self.assertEqual(provider.call_count, 2)

    def test_edge_tts_stream_saves_audio_and_sentence_timings(self):
        class FixtureTts:
            async def stream(self):
                yield {"type": "audio", "data": b"synthetic audio"}
                yield {"type": "SentenceBoundary", "offset": 0, "duration": 5_000_000, "text": "A test."}

        output = self.allocate()
        with patch("edge_tts.Communicate", return_value=FixtureTts()) as provider:
            submit = self.client.post("/v1/tts/jobs", headers=self.headers, json={
                "text": "A test.", "voice": "en-US-JennyNeural", "rate": "-10%",
                "pitch": "-2Hz", "volume": "+1%", "output_directory": str(output),
            })
            self.assertEqual(submit.status_code, 202, submit.get_json())
            result = self.poll(f"/v1/tts/jobs/{submit.get_json()['job_id']}")
            provider.assert_called_once_with(
                "A test.", "en-US-JennyNeural", rate="-10%", pitch="-2Hz",
                volume="+1%", boundary="SentenceBoundary",
            )
        self.assertEqual(result["sentence_timings"][0]["durationSeconds"], 0.5)
        self.assertEqual((output / "speech.mp3").read_bytes(), b"synthetic audio")

    def test_watermark_stays_clear_of_countdown(self):
        image = self.directory / "image.png"
        Image.new("RGB", (144, 144), "orange").save(image)
        question = {
            "sentence_with_blank": "It is ____.",
            "answer": "sour",
            "sentence_with_answer": "It is sour.",
            "supporting_translation": "这是酸的。",
            "supporting_translation_answer": "酸的",
            "phonetic": "/saʊər/",
            "image_path": str(image),
            "image_presentation": "photo",
        }
        plain = self.directory / "plain.png"
        marked = self.directory / "marked.png"
        for width, height in [(540, 960), (1080, 1920), (1440, 960)]:
            params = {"width": width, "height": height, "style": {"background_color": "d9f1f7"}}
            with self.subTest(width=width, height=height):
                _frame(plain, params, question, "question", countdown=3)
                params["style"]["watermark"] = {"text": "学" * 64}
                _frame(marked, params, question, "question", countdown=3)
                with Image.open(plain) as first, Image.open(marked) as second:
                    changed = ImageChops.difference(first, second).getbbox()
                    self.assertIsNotNone(changed)
                    self.assertGreater(changed[2], width * .9)
                    self.assertGreater(changed[1], height * .9)
                    self.assertLess(changed[2], width)
                    self.assertLess(changed[3], height)
                    area = _countdown_box(width, height)
                    self.assertIsNone(ImageChops.difference(first.crop(area), second.crop(area)).getbbox())

    def test_output_and_pdf_preflight(self):
        for path, expected in [(self.shared, True), (self.root, True), (self.directory, False)]:
            result = self.client.post("/health/output", headers=self.headers, json={"directory": str(path)})
            self.assertEqual(result.status_code, 200 if expected else 503)
            self.assertEqual(result.get_json(), {"ok": expected})
        response = self.client.get("/v1/video/vocabulary-quiz/pdf/health", headers=self.headers)
        self.assertEqual(response.get_json(), {"ok": True})

    def test_renders_pdf_and_real_video(self):
        source = self.shared / str(uuid4())
        source.mkdir()
        image = source / "image.png"
        card = Image.new("RGB", (144, 144), "white")
        ImageDraw.Draw(card).ellipse((22, 22, 122, 122), fill="orange")
        card.save(image)
        audio = source / "question.wav"
        with wave.open(str(audio), "wb") as writer:
            writer.setparams((1, 2, 24000, 0, "NONE", "not compressed"))
            writer.writeframes(b"\0\0" * 12000)
        payload = {
            "template": "vocabulary_quiz",
            "width": 540, "height": 960, "fps": 15,
            "timing": {"minimum_question_seconds": 0.5, "minimum_answer_seconds": 0.5},
            "questions": [{
                "sentence_with_blank": "It is ____.", "answer": "sour", "sentence_with_answer": "It is sour.",
                "supporting_translation": "这是酸的。", "supporting_translation_answer": "酸的", "phonetic": "/saʊər/",
                "question_speech_text": "It is", "image_path": str(image),
                "question_audio_path": str(audio), "answer_audio_path": str(audio),
            }],
        }
        pdf_directory = self.shared / str(uuid4())
        pdf_directory.mkdir()
        for watermark in [None, {}, {"text": "  "}, {"text": "two\nlines"}, {"text": "x" * 65}]:
            with self.subTest(watermark=watermark):
                rejected = self.client.post(
                    "/v1/video/vocabulary-quiz/pdf", headers=self.headers,
                    json={**payload, "output_directory": str(pdf_directory),
                          "style": {"watermark": watermark}},
                )
                self.assertEqual(rejected.status_code, 400)
                self.assertIn("style.watermark", rejected.get_json()["error"]["message"])
        payload["style"] = {"watermark": {"text": "Fixture 学习"}}
        with patch.dict(os.environ, {"FFMPEG_PATH": "unused-by-pdf"}):
            pdf = self.client.post("/v1/video/vocabulary-quiz/pdf", headers=self.headers,
                                   json={**payload, "output_directory": str(pdf_directory)})
        self.assertEqual(pdf.status_code, 200, pdf.get_json())
        self.assertTrue((pdf_directory / "quiz.pdf").read_bytes().startswith(b"%PDF-"))

        async_directory = self.allocate()
        inputs = async_directory / "inputs"
        inputs.mkdir()
        staged_image = inputs / "0-image.png"
        shutil.copyfile(image, staged_image)
        async_payload = {
            **payload, "output_directory": str(async_directory),
            "questions": [{**payload["questions"][0], "image_path": str(staged_image)}],
        }
        pdf_job = self.client.post("/v1/video/vocabulary-quiz/pdf-jobs", headers=self.headers, json=async_payload)
        self.assertEqual(pdf_job.status_code, 202, pdf_job.get_json())
        completed = self.poll(f"/v1/video/jobs/{pdf_job.get_json()['job_id']}")
        self.assertEqual(completed["files"][0]["path"], "quiz.pdf")
        self.assertTrue((async_directory / "quiz.pdf").read_bytes().startswith(b"%PDF-"))

        broken = source / "broken.png"
        broken.write_bytes(b"not a PNG")
        broken_payload = {
            **payload, "output_directory": str(self.allocate()),
            "questions": [{**payload["questions"][0], "image_path": str(broken)}],
        }
        broken_job = self.client.post("/v1/video/vocabulary-quiz/pdf-jobs", headers=self.headers, json=broken_payload)
        self.assertEqual(broken_job.status_code, 202)
        failure = self.poll(f"/v1/video/jobs/{broken_job.get_json()['job_id']}", "failed")
        self.assertEqual((failure["error_code"], failure["stage"]), ("invalid_asset", "render"))

        entered = Event()
        resume = Event()
        cancel_directory = self.allocate()
        def pause_render(params, check_cancelled):
            entered.set()
            self.assertTrue(resume.wait(10))
            check_cancelled()
            self.fail("Cancelled render should stop here")

        with patch("media_backend.services.video.templates.vocabulary_quiz.create_vocabulary_quiz_pdf", side_effect=pause_render):
            job = self.client.post("/v1/video/vocabulary-quiz/pdf-jobs", headers=self.headers,
                                   json={**payload, "output_directory": str(cancel_directory)})
            try:
                self.assertEqual(job.status_code, 202)
                self.assertTrue(entered.wait(10))
                path = f"/v1/video/jobs/{job.get_json()['job_id']}"
                cancelled = self.client.delete(path, headers=self.headers)
                self.assertEqual(cancelled.get_json()["status"], "cancelling")
            finally:
                resume.set()
            self.poll(path, "cancelled")
            self.assertEqual(list(cancel_directory.iterdir()), [])

        video_directory = self.allocate()
        ffmpeg = shutil.which("ffmpeg") or ""
        with patch.dict(os.environ, {"FFMPEG_PATH": ffmpeg}):
            video = self.client.post("/v1/video/template-jobs", headers=self.headers,
                                     json={**payload, "output_directory": str(video_directory)})
        self.assertEqual(video.status_code, 202, video.get_json())
        result = self.poll(f"/v1/video/jobs/{video.get_json()['job_id']}")
        self.assertEqual(result["files"][0]["path"], "video.mp4")
        self.assertEqual((video_directory / "video.mp4").read_bytes()[4:8], b"ftyp")
