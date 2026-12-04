from pathlib import Path


class StorageError(ValueError):
    pass


class MediaStorage:
    def __init__(self, base: str):
        directory = Path(base)
        if not directory.is_absolute():
            raise StorageError("LOOP_MCP_MEDIA_DIRECTORY must be an absolute path")
        self.root = (directory / ".sedona" / "artifacts" / "media-mcp").resolve()
        self.root.mkdir(parents=True, mode=0o700, exist_ok=True)

    def _checked_path(self, value) -> Path:
        if not isinstance(value, str) or "\0" in value:
            raise StorageError("A media path is required")
        path = Path(value)
        if not path.is_absolute():
            raise StorageError("Media paths must be absolute")
        real = path.resolve()
        if real != path or real == self.root or not real.is_relative_to(self.root):
            raise StorageError("Media paths must be within the configured media directory")
        return real

    def validate_request(self, value, *, quiz: bool) -> None:
        if not isinstance(value, dict):
            raise StorageError("Request must be a JSON object")
        output = self._checked_path(value.get("output_directory"))
        if output.parent != self.root or not output.is_dir():
            raise StorageError("The output directory must be preallocated under the media root")
        if not quiz:
            return
        questions = value.get("questions")
        if not isinstance(questions, list) or not 1 <= len(questions) <= 20:
            raise StorageError("questions must contain between 1 and 20 items")
        for question in questions:
            if not isinstance(question, dict):
                raise StorageError("Each question must be an object")
            for field in ("image_path", "question_audio_path", "answer_audio_path"):
                path = self._checked_path(question.get(field))
                if path.parent.parent != self.root or not path.is_file():
                    raise StorageError("Quiz assets must be files in a Media output directory")
