from flask import Blueprint, Response, jsonify, request, stream_with_context

from .schemas import ValidationError, parse_image_request
from .service import ImageReadinessError, ImageServiceError, image_service

image_blueprint = Blueprint("image", __name__)


@image_blueprint.get("/v1/image/health")
def health():
    result = image_service.health()
    return jsonify(result), 200 if result["ok"] else 503


@image_blueprint.post("/v1/image/jobs")
def create_job():
    try:
        return jsonify(image_service.submit(parse_image_request(request.get_json(silent=True)))), 202
    except ValidationError as error:
        return jsonify({"error": {"code": "invalid_request", "message": str(error)}}), 400
    except ImageReadinessError as error:
        return jsonify({"error": error.details()}), 503
    except ImageServiceError as error:
        return jsonify({"error": {"code": "image_service_unavailable", "message": str(error)}}), 503


@image_blueprint.get("/v1/image/jobs/<job_id>")
def get_job(job_id: str):
    try:
        result = image_service.get_job(job_id)
        return jsonify(result), 404 if result["status"] == "not_found" else 200
    except ImageServiceError as error:
        return jsonify({"error": {"code": "image_service_unavailable", "message": str(error)}}), 503


@image_blueprint.get("/v1/image/jobs/<job_id>/events")
def stream_job(job_id: str):
    return Response(
        stream_with_context(image_service.stream_job(job_id)),
        headers={
            "Cache-Control": "no-cache, no-transform",
            "X-Accel-Buffering": "no",
        },
        mimetype="text/event-stream",
    )


@image_blueprint.delete("/v1/image/jobs/<job_id>")
def cancel_job(job_id: str):
    try:
        if not image_service.cancel(job_id):
            return jsonify({"error": {"code": "job_not_cancellable", "message": "Image job cannot be cancelled"}}), 409
        return jsonify({"job_id": job_id, "status": "cancelled"})
    except ImageServiceError as error:
        return jsonify({"error": {"code": "image_service_unavailable", "message": str(error)}}), 503
