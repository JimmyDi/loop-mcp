import hmac
import os

from flask import Flask, jsonify, request

from .services.image.routes import image_blueprint
from .services.tts.routes import tts_blueprint
from .services.video.routes import video_blueprint
from .storage import MediaStorage, StorageError


MEDIA_WRITE_ENDPOINTS = {
    "image.create_job": False,
    "tts.create_job": False,
    "video.create_template_job": True,
    "video.vocabulary_quiz_pdf": True,
    "video.create_pdf_job": True,
}


def create_app() -> Flask:
    app = Flask(__name__)
    app.config["MAX_CONTENT_LENGTH"] = 1024 * 1024
    storage = MediaStorage(os.environ.get("LOOP_MCP_MEDIA_DIRECTORY", ""))
    token = os.environ.get("LOCAL_SERVICE_TOKEN", "").encode()

    @app.before_request
    def authorize_request():
        if token:
            scheme, _, credential = request.headers.get("Authorization", "").partition(" ")
            if scheme.lower() != "bearer" or not hmac.compare_digest(token, credential.encode()):
                return jsonify({"error": {"code": "unauthorized", "message": "Unauthorized"}}), 401
        if request.endpoint in MEDIA_WRITE_ENDPOINTS:
            try:
                storage.validate_request(
                    request.get_json(silent=True), quiz=MEDIA_WRITE_ENDPOINTS[request.endpoint]
                )
            except StorageError as error:
                return jsonify({"error": {"code": "invalid_request", "message": str(error)}}), 400

    @app.get("/health")
    @app.get("/health/live")
    def health():
        return jsonify({"ok": True, "service": "loop-mcp-media-backend", "protocol_version": 1})

    @app.post("/health/output")
    def output_health():
        value = request.get_json(silent=True)
        try:
            storage.check_output(value.get("directory") if isinstance(value, dict) else None)
        except (StorageError, OSError):
            return jsonify({"ok": False}), 503
        return jsonify({"ok": True})

    for blueprint in (image_blueprint, tts_blueprint, video_blueprint):
        app.register_blueprint(blueprint)
    return app
