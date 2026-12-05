from flask import Blueprint, Response, jsonify, request, stream_with_context

from .validation import ValidationError
from .vocabulary_schema import parse_vocabulary_quiz_request
from .service import VideoServiceError, video_service

video_blueprint = Blueprint("video", __name__)


def parse_quiz_request(value):
    if not isinstance(value, dict) or value.get("template") != "vocabulary_quiz":
        raise ValidationError("template must be vocabulary_quiz")
    return parse_vocabulary_quiz_request(value)


@video_blueprint.get("/v1/video/health")
def health():
    result = video_service.health()
    return jsonify(result), 200 if result["ok"] else 503


@video_blueprint.post("/v1/video/vocabulary-quiz/pdf")
def vocabulary_quiz_pdf():
    try:
        params = parse_quiz_request(request.get_json(silent=True))
        return jsonify(video_service.vocabulary_quiz_pdf(params)), 200
    except ValidationError as error:
        return jsonify({"error": {"code": "invalid_request", "message": str(error)}}), 400
    except VideoServiceError as error:
        return jsonify({"error": {"code": "video_service_unavailable", "message": str(error)}}), 503


@video_blueprint.post("/v1/video/template-jobs")
def create_template_job():
    try:
        return jsonify(video_service.submit_template(parse_quiz_request(request.get_json(silent=True)))), 202
    except ValidationError as error:
        return jsonify({"error": {"code": "invalid_request", "message": str(error)}}), 400
    except VideoServiceError as error:
        return jsonify({"error": {"code": "video_service_unavailable", "message": str(error)}}), 503


@video_blueprint.get("/v1/video/vocabulary-quiz/pdf/health")
def pdf_health():
    try:
        from PIL import Image, PdfImagePlugin

        ok = bool(Image and PdfImagePlugin)
    except ImportError:
        ok = False
    return jsonify({"ok": ok}), 200 if ok else 503


@video_blueprint.post("/v1/video/vocabulary-quiz/pdf-jobs")
def create_pdf_job():
    try:
        return jsonify(video_service.submit_pdf(parse_quiz_request(request.get_json(silent=True)))), 202
    except ValidationError as error:
        return jsonify({"error": {"code": "invalid_request", "message": str(error)}}), 400


@video_blueprint.get("/v1/video/jobs/<job_id>")
def get_job(job_id: str):
    result = video_service.get_job(job_id)
    return jsonify(result), 404 if result["status"] == "not_found" else 200


@video_blueprint.get("/v1/video/jobs/<job_id>/events")
def stream_job(job_id: str):
    return Response(
        stream_with_context(video_service.stream_job(job_id)),
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
        mimetype="text/event-stream",
    )


@video_blueprint.delete("/v1/video/jobs/<job_id>")
def cancel_job(job_id: str):
    if not video_service.cancel(job_id):
        return jsonify({"error": {"code": "job_not_cancellable", "message": "Video job cannot be cancelled"}}), 409
    status = video_service.get_job(job_id)["status"]
    return jsonify({"job_id": job_id, "status": "cancelled" if status == "cancelled" else "cancelling"})
