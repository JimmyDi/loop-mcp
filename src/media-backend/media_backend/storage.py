import os
from tempfile import TemporaryFile
from pathlib import Path
from uuid import UUID


class StorageError(ValueError):
    pass


class MediaStorage:
    def __init__(self, base: str):
        directory = Path(base)
        if not directory.is_absolute():
            raise StorageError("LOOP_MCP_MEDIA_DIRECTORY must be an absolute path")
        self.root = (directory / "loop-mcp-media").resolve()
        self.root.mkdir(parents=True, mode=0o700, exist_ok=True)

        shared = os.environ.get("LOOP_MCP_MEDIA_ARTIFACT_ROOT")
        if shared and not Path(shared).is_absolute():
            raise StorageError("LOOP_MCP_MEDIA_ARTIFACT_ROOT must be an absolute path")
        self.shared = Path(shared).resolve(strict=True) if shared else None
        if self.shared is not None and not self.shared.is_dir():
            raise StorageError("Artifact root must be a directory")
        if self.shared and (self.shared.is_relative_to(self.root) or self.root.is_relative_to(self.shared)):
            raise StorageError("Artifact root and Media scratch storage must be separate")

    def _checked_path(self, value) -> Path:
        if not isinstance(value, str) or "\0" in value:
            raise StorageError("A media path is required")
        path = Path(value)
        if not path.is_absolute():
            raise StorageError("Media paths must be absolute")
        real = path.resolve()
        if real != path or not (real.is_relative_to(self.root) or (self.shared and real.is_relative_to(self.shared))):
            raise StorageError("Media paths must be within the configured media directory")
        return real

    def check_output(self, value) -> None:
        directory = self._checked_path(value)
        if directory != self.root and not (self.shared and directory.is_relative_to(self.shared)):
            raise StorageError("Use the scratch root or a shared output directory")
        with TemporaryFile(dir=directory):
            pass

    def validate_request(self, value, *, quiz: bool) -> None:
        if not isinstance(value, dict):
            raise StorageError("Request must be a JSON object")
        output = self._checked_path(value.get("output_directory"))
        try:
            job = UUID(output.name, version=4)
            valid_id = str(job) == output.name
        except ValueError:
            valid_id = False
        allowed = output.parent == self.root or (
            self.shared is not None and output.parent.is_relative_to(self.shared)
        )
        if not allowed or not output.is_dir() or not valid_id:
            raise StorageError("The output directory must be preallocated under the media root")
        staged = output / "inputs"
        allowed_entries = {staged} if quiz and output.parent == self.root and staged.is_dir() and not staged.is_symlink() else set()
        if set(output.iterdir()) - allowed_entries:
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
                shared_input = self.shared is not None and path.is_relative_to(self.shared)
                staged_input = path.parent.parent == self.root or (
                    path.parent.name == "inputs" and path.parent.parent.parent == self.root
                )
                if not path.is_file() or not (shared_input or staged_input):
                    raise StorageError("Quiz assets must be files in a Media output directory")
