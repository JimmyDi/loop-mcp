from flask import Blueprint, Response, jsonify, request, stream_with_context

from .schemas import ValidationError, parse_tts_request
from .service import tts_service

tts_blueprint = Blueprint("tts", __name__)


@tts_blueprint.get("/v1/tts/health")
def health():
    try:
        import edge_tts
        return jsonify({"ok": True, "backend": "edge-tts", "version": edge_tts.__version__})
    except Exception as error:
        return jsonify({"ok": False, "error": str(error)}), 503


@tts_blueprint.post("/v1/tts/jobs")
def create_job():
    try:
        return jsonify(tts_service.submit(parse_tts_request(request.get_json(silent=True)))), 202
    except ValidationError as error:
        return jsonify({"error": {"code": "invalid_request", "message": str(error)}}), 400


@tts_blueprint.get("/v1/tts/jobs/<job_id>")
def get_job(job_id: str):
    result = tts_service.get_job(job_id)
    return jsonify(result), 404 if result["status"] == "not_found" else 200


@tts_blueprint.get("/v1/tts/jobs/<job_id>/events")
def stream_job(job_id: str):
    return Response(
        stream_with_context(tts_service.stream_job(job_id)),
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
        mimetype="text/event-stream",
    )


@tts_blueprint.delete("/v1/tts/jobs/<job_id>")
def cancel_job(job_id: str):
    if not tts_service.cancel(job_id):
        return jsonify({"error": {"code": "job_not_cancellable", "message": "TTS job cannot be cancelled"}}), 409
    return jsonify({"job_id": job_id, "status": "cancelled"})
