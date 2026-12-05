import re

from .validation import ValidationError, absolute_file, artifacts_output_directory, integer, number


def parse_vocabulary_quiz_request(value) -> dict:
    title = value.get("title", "Vocabulary Challenge")
    if not isinstance(title, str) or not title.strip() or len(title) > 120:
        raise ValidationError("title must contain 1-120 characters")
    raw_questions = value.get("questions")
    if not isinstance(raw_questions, list) or not 1 <= len(raw_questions) <= 20:
        raise ValidationError("questions must contain between 1 and 20 items")
    questions = []
    for index, raw in enumerate(raw_questions):
        if not isinstance(raw, dict):
            raise ValidationError(f"questions[{index}] must be an object")
        fields = {}
        text_fields = (
            ("sentence_with_blank", 300),
            ("answer", 100),
            ("sentence_with_answer", 300),
            ("supporting_translation", 200),
            ("supporting_translation_answer", 80),
            ("phonetic", 100),
            ("question_speech_text", 300),
        )
        for key, maximum in text_fields:
            text = raw.get(key)
            if not isinstance(text, str) or not text.strip() or len(text) > maximum:
                raise ValidationError(f"questions[{index}].{key} is invalid")
            fields[key] = text.strip()
        if fields["sentence_with_blank"].count("____") != 1:
            raise ValidationError(
                f"questions[{index}].sentence_with_blank must contain exactly one ____"
            )
        if "_" in fields["supporting_translation"]:
            raise ValidationError(
                f"questions[{index}].supporting_translation must not contain underscores"
            )
        if fields["supporting_translation_answer"].casefold() not in fields["supporting_translation"].casefold():
            raise ValidationError(
                f"questions[{index}].supporting_translation_answer must appear in supporting_translation"
            )
        if fields["answer"].casefold() not in fields["sentence_with_answer"].casefold():
            raise ValidationError(
                f"questions[{index}].sentence_with_answer must contain the answer"
            )
        if re.search(
            rf"(?<!\w){re.escape(fields['answer'])}(?!\w)",
            fields["question_speech_text"],
            re.IGNORECASE,
        ):
            raise ValidationError(
                f"questions[{index}].question_speech_text must not reveal the answer"
            )
        fields["image_path"] = absolute_file(
            raw.get("image_path"),
            f"questions[{index}].image_path",
            {".png", ".jpg", ".jpeg", ".webp"},
        )
        image_presentation = raw.get("image_presentation", "contain")
        if image_presentation not in {"contain", "photo"}:
            raise ValidationError(
                f"questions[{index}].image_presentation must be contain or photo"
            )
        fields["image_presentation"] = image_presentation
        audio_extensions = {".mp3", ".wav", ".m4a", ".aac", ".flac"}
        fields["question_audio_path"] = absolute_file(
            raw.get("question_audio_path"),
            f"questions[{index}].question_audio_path",
            audio_extensions,
        )
        fields["answer_audio_path"] = absolute_file(
            raw.get("answer_audio_path"),
            f"questions[{index}].answer_audio_path",
            audio_extensions,
        )
        questions.append(fields)

    width = integer(value.get("width", 1080), "width", 540, 2160)
    height = integer(value.get("height", 1920), "height", 960, 3840)
    if width % 2 or height % 2:
        raise ValidationError("width and height must be even numbers")
    timing = value.get("timing", {})
    style = value.get("style", {})
    if not isinstance(timing, dict) or not isinstance(style, dict):
        raise ValidationError("timing and style must be objects")
    background = style.get("background_color", "D9F1F7")
    if not isinstance(background, str) or not re.fullmatch(r"#?[0-9A-Fa-f]{6}", background):
        raise ValidationError("style.background_color must be a six-digit hex color")
    normalized_style = {"background_color": background.removeprefix("#").lower()}
    if "watermark" in style:
        watermark = style["watermark"]
        if not isinstance(watermark, dict) or set(watermark) != {"text"}:
            raise ValidationError("style.watermark must be an object containing only text")
        text = watermark["text"]
        if (
            not isinstance(text, str)
            or not text.strip()
            or len(text) > 64
            or re.search(r"[\x00-\x1f\x7f-\x9f\ud800-\udfff\u2028\u2029]", text)
        ):
            raise ValidationError("style.watermark.text must be single-line text of 1-64 characters")
        normalized_style["watermark"] = {"text": text.strip()}

    return {
        "template": "vocabulary_quiz",
        "title": title.strip(),
        "questions": questions,
        "output_directory": artifacts_output_directory(value.get("output_directory")),
        "width": width,
        "height": height,
        "fps": integer(value.get("fps", 30), "fps", 15, 60),
        "timing": {
            "speech_tail_seconds": number(timing.get("speech_tail_seconds", .5), "timing.speech_tail_seconds", 0, 5),
            "minimum_question_seconds": number(timing.get("minimum_question_seconds", 3), "timing.minimum_question_seconds", .5, 30),
            "countdown_step_seconds": 1.0,
            "minimum_answer_seconds": number(timing.get("minimum_answer_seconds", 2), "timing.minimum_answer_seconds", .5, 30),
        },
        "style": normalized_style,
    }
