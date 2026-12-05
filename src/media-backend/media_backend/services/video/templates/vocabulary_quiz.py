import math
import re
import shutil
import subprocess
import struct
import wave
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

from ..ffmpeg_utils import InvalidQuizAsset, VideoServiceError, probe_audio_duration
from .text_layout import LEADING_PUNCTUATION, move_leading_punctuation_to_previous_line


_BEEP_STYLES = {
    "light": {
        "duration": 0.32,
    },
}


def _font(size: int, bold: bool = False, cjk: bool = False):
    cjk_names = [
        "/System/Library/Fonts/PingFang.ttc",
        "/System/Library/Fonts/STHeiti Medium.ttc",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc" if bold else "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
        "C:/Windows/Fonts/msyhbd.ttc" if bold else "C:/Windows/Fonts/msyh.ttc",
    ]
    latin_names = (["/System/Library/Fonts/Supplemental/Arial Bold.ttf", "/System/Library/Fonts/Helvetica.ttc"] if bold else ["/System/Library/Fonts/Supplemental/Arial.ttf", "/System/Library/Fonts/Helvetica.ttc"]) + ["/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf" if bold else "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "C:/Windows/Fonts/arialbd.ttf" if bold else "C:/Windows/Fonts/arial.ttf"]
    names = cjk_names + latin_names if cjk else latin_names
    for name in names:
        if Path(name).is_file():
            return ImageFont.truetype(name, size=size)
    return ImageFont.load_default(size=size)


def _text_width(draw, text: str, font) -> float:
    box = draw.textbbox((0, 0), text, font=font)
    return box[2] - box[0]


def _split_text_for_width(draw, text: str, font, max_width: float) -> list[str]:
    tokens = []
    current = ""
    for char in text:
        if char.isspace():
            if current:
                tokens.append(current)
                current = ""
            tokens.append(char)
        else:
            current += char
    if current:
        tokens.append(current)
    if not tokens:
        return [""]

    lines: list[str] = []
    line = ""
    for token in tokens:
        candidate = line + token
        if _text_width(draw, candidate, font) > max_width:
            if line:
                lines.append(line.rstrip())
            line = token.lstrip()
            while _text_width(draw, line, font) > max_width and len(line) > 1:
                piece = ""
                for char in line:
                    if piece and _text_width(draw, piece + char, font) > max_width:
                        break
                    piece += char
                lines.append(piece)
                line = line[len(piece):]
        else:
            line = candidate
    if line.strip() or not lines:
        lines.append(line.rstrip())
    return lines


def _layout_sentence(draw, question: dict, width: int, max_lines: int = 4):
    max_width = width * .88
    for size in range(max(30, int(width * .058)), max(24, int(width * .036)), -2):
        font = _font(size, True)
        slot_width = max(_text_width(draw, question["answer"], font) + size * .50, width * .16)
        prefix, suffix = question["sentence_with_blank"].split("____", 1)
        prefix_lines = _split_text_for_width(draw, prefix, font, max_width)
        suffix_lines = _split_text_for_width(draw, suffix, font, max_width)
        last_prefix_width = _text_width(draw, prefix_lines[-1], font)
        suffix_first_width = _text_width(draw, suffix_lines[0], font) if suffix_lines else 0
        parts: list[dict] = []
        for line in prefix_lines[:-1]:
            parts.append({"prefix": line, "slot": False, "suffix": ""})
        if last_prefix_width + slot_width + suffix_first_width <= max_width:
            parts.append({"prefix": prefix_lines[-1], "slot": True, "suffix": suffix_lines[0] if suffix_lines else ""})
            for line in suffix_lines[1:]:
                parts.append({"prefix": line, "slot": False, "suffix": ""})
        elif last_prefix_width + slot_width <= max_width:
            parts.append({"prefix": prefix_lines[-1], "slot": True, "suffix": ""})
            for line in suffix_lines:
                if line:
                    parts.append({"prefix": line.lstrip(), "slot": False, "suffix": ""})
        else:
            if prefix_lines[-1]:
                parts.append({"prefix": prefix_lines[-1], "slot": False, "suffix": ""})
            if slot_width + suffix_first_width <= max_width:
                parts.append({"prefix": "", "slot": True, "suffix": suffix_lines[0] if suffix_lines else ""})
                for line in suffix_lines[1:]:
                    parts.append({"prefix": line, "slot": False, "suffix": ""})
            else:
                parts.append({"prefix": "", "slot": True, "suffix": ""})
                for line in suffix_lines:
                    if line:
                        parts.append({"prefix": line.lstrip(), "slot": False, "suffix": ""})
        if len(parts) <= max_lines:
            return font, slot_width, parts
    font = _font(max(24, int(width * .036)), True)
    slot_width = max(_text_width(draw, question["answer"], font) + font.size * .50, width * .16)
    prefix, suffix = question["sentence_with_blank"].split("____", 1)
    return font, slot_width, [
        {"prefix": prefix.rstrip(), "slot": True, "suffix": ""},
        {"prefix": suffix.lstrip(), "slot": False, "suffix": ""},
    ]


def _segment_width(draw, segments: list[dict], font) -> float:
    return sum(_text_width(draw, segment["text"], font) for segment in segments)


def _trim_segments(segments: list[dict]) -> list[dict]:
    trimmed = [{**segment} for segment in segments if segment["text"]]
    if trimmed:
        trimmed[0]["text"] = trimmed[0]["text"].lstrip()
        trimmed[-1]["text"] = trimmed[-1]["text"].rstrip()
    return [segment for segment in trimmed if segment["text"]]


def _normal_text_segments(text: str) -> list[dict]:
    return [
        {"text": token, "answer": False}
        for token in re.findall(r"\S+\s*|\s+", text)
        if token
    ]


def _answer_sentence_segments(question: dict) -> list[dict]:
    answer = question["answer"]
    completed = question.get("sentence_with_answer") or question["sentence_with_blank"].replace("____", answer)
    match = re.search(re.escape(answer), completed, flags=re.IGNORECASE)
    if not match:
        prefix, suffix = question["sentence_with_blank"].split("____", 1)
        return _normal_text_segments(prefix) + [{"text": answer, "answer": True}] + _normal_text_segments(suffix)
    return (
        _normal_text_segments(completed[:match.start()])
        + [{"text": completed[match.start():match.end()], "answer": True}]
        + _normal_text_segments(completed[match.end():])
    )


def _split_plain_segment(draw, segment: dict, font, max_width: float) -> tuple[list[dict], dict]:
    pieces: list[dict] = []
    text = segment["text"].lstrip()
    while _text_width(draw, text, font) > max_width and len(text) > 1:
        piece = ""
        for char in text:
            if piece and _text_width(draw, piece + char, font) > max_width:
                break
            piece += char
        pieces.append({"text": piece, "answer": segment["answer"]})
        text = text[len(piece):]
    return pieces, {"text": text, "answer": segment["answer"]}


def _wrap_segments(draw, segments: list[dict], font, max_width: float) -> list[list[dict]]:
    lines: list[list[dict]] = []
    line: list[dict] = []
    for segment in segments:
        candidate_segment = {**segment}
        if not line:
            candidate_segment["text"] = candidate_segment["text"].lstrip()
        if not candidate_segment["text"]:
            continue
        candidate = line + [candidate_segment]
        if _segment_width(draw, candidate, font) <= max_width:
            line = candidate
            continue
        if line:
            lines.append(_trim_segments(line))
            line = []
            candidate_segment["text"] = candidate_segment["text"].lstrip()
        if _text_width(draw, candidate_segment["text"], font) > max_width and not candidate_segment["answer"]:
            pieces, candidate_segment = _split_plain_segment(draw, candidate_segment, font, max_width)
            lines.extend([[piece] for piece in pieces])
        line = [candidate_segment] if candidate_segment["text"] else []
    if line:
        lines.append(_trim_segments(line))
    return [line for line in lines if line]


def _answer_line_is_isolated(line: list[dict]) -> bool:
    has_answer = any(segment["answer"] for segment in line)
    has_context = any(segment["text"].strip() and not segment["answer"] for segment in line)
    return has_answer and not has_context


def _layout_answer_sentence(draw, question: dict, width: int, max_lines: int = 4):
    max_width = width * .88
    segments = _answer_sentence_segments(question)
    best = None
    for size in range(max(30, int(width * .058)), max(24, int(width * .036)), -2):
        font = _font(size, True)
        lines = _wrap_segments(draw, segments, font, max_width)
        if not best or len(lines) < len(best[1]):
            best = (font, lines)
        if len(lines) <= max_lines and not any(_answer_line_is_isolated(line) for line in lines):
            return font, lines
    if best:
        return best
    font = _font(max(24, int(width * .036)), True)
    return font, _wrap_segments(draw, segments, font, max_width)


def _phonetic_layout(width: int, font) -> tuple[ImageFont.FreeTypeFont, int, int]:
    phonetic_font = _font(max(22, int(width * .032)))
    phonetic_gap = max(6, int(font.size * .16))
    phonetic_extra = int(phonetic_font.size * 1.18) + phonetic_gap
    return phonetic_font, phonetic_gap, phonetic_extra


def _fixed_sentence_layout(draw, width: int, y: int, question: dict) -> tuple[ImageFont.FreeTypeFont, float, list[dict], int]:
    font, slot_width, lines = _layout_sentence(draw, question, width)
    _phonetic_font, _phonetic_gap, phonetic_extra = _phonetic_layout(width, font)
    phonetic_extra = phonetic_extra if question.get("phonetic") else 0
    line_height = max(int(font.size * 1.32), int(font.size * 1.06) + phonetic_extra)
    positioned_lines = []
    for index, line in enumerate(lines):
        prefix = line["prefix"]
        suffix = line["suffix"]
        prefix_width = _text_width(draw, prefix, font)
        suffix_width = _text_width(draw, suffix, font) if suffix else 0
        content_width = prefix_width + suffix_width
        if line["slot"]:
            content_width += slot_width
        x = (width - content_width) / 2
        slot_x = x + prefix_width if line["slot"] else None
        suffix_x = (slot_x + slot_width) if line["slot"] else x + prefix_width
        positioned_lines.append({
            **line,
            "line_y": y + index * line_height,
            "prefix_x": x,
            "slot_x": slot_x,
            "suffix_x": suffix_x,
        })
    return font, slot_width, positioned_lines, line_height


def _sentence_block_height(draw, width: int, question: dict, answer_visible: bool) -> int:
    font, _slot_width, lines, _line_height = _fixed_sentence_layout(draw, width, 0, question)
    phonetic_font, phonetic_gap, phonetic_extra = _phonetic_layout(width, font)
    phonetic_extra = phonetic_extra if question.get("phonetic") else 0
    last_bottom = 0
    for line in lines:
        line_y = line["line_y"]
        if line["slot"]:
            baseline = line_y + int(font.size * 1.03)
            if answer_visible and question.get("phonetic"):
                last_bottom = max(last_bottom, baseline + phonetic_gap + int(phonetic_font.size * 1.18))
            else:
                last_bottom = max(last_bottom, baseline + phonetic_extra)
        last_bottom = max(last_bottom, line_y + int(font.size * 1.10))
    return last_bottom


def _draw_answer_sentence(draw, width: int, y: int, question: dict):
    font, lines = _layout_answer_sentence(draw, question, width)
    phonetic_font, phonetic_gap, phonetic_extra = _phonetic_layout(width, font)
    underline_width = max(3, int(width * .004))
    phonetic_extra = phonetic_extra if question.get("phonetic") else 0
    line_height = max(int(font.size * 1.32), int(font.size * 1.06) + phonetic_extra)
    last_bottom = y
    for index, line in enumerate(lines):
        line_y = y + index * line_height
        content_width = _segment_width(draw, line, font)
        x = (width - content_width) / 2
        line_bottom = line_y + int(font.size * 1.10)
        for segment in line:
            color = "#D62828" if segment["answer"] else "#172033"
            draw.text((x, line_y), segment["text"], fill=color, font=font)
            segment_width = _text_width(draw, segment["text"], font)
            if segment["answer"]:
                baseline = line_y + int(font.size * 1.03)
                draw.line((x, baseline, x + segment_width, baseline), fill="#172033", width=underline_width)
                phonetic = question.get("phonetic", "")
                if phonetic:
                    phonetic_width = _text_width(draw, phonetic, phonetic_font)
                    phonetic_y = baseline + phonetic_gap
                    draw.text((x + (segment_width - phonetic_width) / 2, phonetic_y), phonetic, fill="#D62828", font=phonetic_font)
                    line_bottom = max(line_bottom, phonetic_y + int(phonetic_font.size * 1.18))
            x += segment_width
        last_bottom = max(last_bottom, line_bottom)
    return last_bottom


def _draw_sentence(draw, width: int, y: int, question: dict, answer_visible: bool):
    font, slot_width, lines, _line_height = _fixed_sentence_layout(draw, width, y, question)
    phonetic_font, phonetic_gap, phonetic_extra = _phonetic_layout(width, font)
    phonetic_extra = phonetic_extra if question.get("phonetic") else 0
    underline_width = max(3, int(width * .004))
    last_bottom = y
    for line in lines:
        line_y = line["line_y"]
        prefix = line["prefix"]
        suffix = line["suffix"]
        x = line["prefix_x"]
        draw.text((x, line_y), prefix, fill="#172033", font=font)
        cursor_x = line["slot_x"] if line["slot"] else line["suffix_x"]
        if line["slot"]:
            baseline = line_y + int(font.size * 1.03)
            draw.line((cursor_x, baseline, cursor_x + slot_width, baseline), fill="#172033", width=underline_width)
            if answer_visible:
                answer_width = _text_width(draw, question["answer"], font)
                draw.text((cursor_x + (slot_width - answer_width) / 2, line_y), question["answer"], fill="#D62828", font=font)
                phonetic = question.get("phonetic", "")
                if phonetic:
                    phonetic_width = _text_width(draw, phonetic, phonetic_font)
                    phonetic_y = baseline + phonetic_gap
                    draw.text((cursor_x + (slot_width - phonetic_width) / 2, phonetic_y), phonetic, fill="#D62828", font=phonetic_font)
                    last_bottom = max(last_bottom, phonetic_y + int(phonetic_font.size * 1.18))
            else:
                last_bottom = max(last_bottom, baseline + phonetic_extra)
            cursor_x += slot_width
        if suffix:
            draw.text((line["suffix_x"], line_y), suffix, fill="#172033", font=font)
        last_bottom = max(last_bottom, line_y + int(font.size * 1.10))
    return last_bottom


def _draw_countdown(draw, width: int, height: int, value: int, progress: float):
    center = (width / 2, height * .865)
    radius = max(50, int(width * .072))
    stroke = max(7, int(width * .010))
    box = (center[0] - radius, center[1] - radius, center[0] + radius, center[1] + radius)
    draw.arc(box, -90, 270, fill="#9BC8D4", width=stroke)
    end = -90 + max(0, min(1, progress)) * 360
    draw.arc(box, -90, end, fill="#20C7D9", width=stroke)
    angle = math.radians(end)
    dot = (center[0] + radius * math.cos(angle), center[1] + radius * math.sin(angle))
    dot_radius = stroke * 1.08
    draw.ellipse((dot[0] - dot_radius, dot[1] - dot_radius, dot[0] + dot_radius, dot[1] + dot_radius), fill="#FF7A45")
    count_font = _font(max(62, int(width * .105)), True)
    label = str(value)
    bbox = draw.textbbox((0, 0), label, font=count_font)
    draw.text((center[0] - (bbox[2] - bbox[0]) / 2, center[1] - (bbox[3] - bbox[1]) / 2 - bbox[1]), label, fill="#172033", font=count_font)


def _countdown_box(width: int, height: int) -> tuple[int, int, int, int]:
    center_x = width / 2
    center_y = height * .865
    radius = max(50, int(width * .072))
    stroke = max(7, int(width * .010))
    extent = radius + stroke * 1.2
    return (
        max(0, int(center_x - extent)),
        max(0, int(center_y - extent)),
        min(width, math.ceil(center_x + extent)),
        min(height, math.ceil(center_y + extent)),
    )


def _countdown_top(width: int, height: int) -> int:
    return _countdown_box(width, height)[1]


def _translation_y(sentence_bottom: int, height: int) -> int:
    return sentence_bottom + max(14, int(height * .012))


def _move_leading_punctuation_to_previous_line(lines: list[str]) -> list[str]:
    return move_leading_punctuation_to_previous_line(lines)


def _translation_layout(draw, text: str, width: int, max_lines: int = 2):
    max_width = width * .86
    for size in range(max(26, int(width * .043)), max(22, int(width * .032)), -2):
        font = _font(size, True, cjk=True)
        lines = _move_leading_punctuation_to_previous_line(_split_text_for_width(draw, text, font, max_width))
        if len(lines) <= max_lines:
            return font, lines
    font = _font(max(22, int(width * .032)), True, cjk=True)
    return font, _move_leading_punctuation_to_previous_line(_split_text_for_width(draw, text, font, max_width))


def _translation_segments(text: str, highlight_text: str = "") -> list[dict]:
    if not highlight_text:
        return [{"text": text, "answer": False}]
    match = re.search(re.escape(highlight_text), text, flags=re.IGNORECASE)
    if not match:
        return [{"text": text, "answer": False}]
    return [
        segment
        for segment in (
            {"text": text[:match.start()], "answer": False},
            {"text": text[match.start():match.end()], "answer": True},
            {"text": text[match.end():], "answer": False},
        )
        if segment["text"]
    ]


def _translation_highlight_padding(font) -> tuple[int, int, int, int]:
    return (
        max(6, int(font.size * .32)),
        max(2, int(font.size * .10)),
        max(10, int(font.size * .24)),
        max(2, int(font.size * .035)),
    )


def _translation_segment_width(draw, segment: dict, font) -> float:
    width = _text_width(draw, segment["text"], font)
    if segment["answer"]:
        padding_x, _padding_y, _radius, _outline = _translation_highlight_padding(font)
        width += padding_x * 2
    return width


def _translation_line_width(draw, segments: list[dict], font) -> float:
    return sum(_translation_segment_width(draw, segment, font) for segment in segments)


def _move_leading_punctuation_segments_to_previous_line(lines: list[list[dict]]) -> list[list[dict]]:
    normalized = [line for line in lines if line]
    for index in range(1, len(normalized)):
        while normalized[index] and normalized[index][0]["text"] and normalized[index][0]["text"][0] in LEADING_PUNCTUATION:
            punctuation = normalized[index][0]["text"][0]
            normalized[index][0]["text"] = normalized[index][0]["text"][1:]
            if not normalized[index][0]["text"]:
                normalized[index].pop(0)
            normalized[index - 1].append({"text": punctuation, "answer": False})
    return [line for line in normalized if line]


def _wrap_translation_segments(draw, segments: list[dict], font, max_width: float) -> list[list[dict]]:
    lines: list[list[dict]] = []
    line: list[dict] = []
    for segment in segments:
        candidate_segment = {**segment}
        if not line:
            candidate_segment["text"] = candidate_segment["text"].lstrip()
        if not candidate_segment["text"]:
            continue
        candidate = line + [candidate_segment]
        if _translation_line_width(draw, candidate, font) <= max_width:
            line = candidate
            continue
        if line:
            lines.append(_trim_segments(line))
            line = []
            candidate_segment["text"] = candidate_segment["text"].lstrip()
        if _translation_segment_width(draw, candidate_segment, font) > max_width and not candidate_segment["answer"]:
            pieces, candidate_segment = _split_plain_segment(draw, candidate_segment, font, max_width)
            lines.extend([[piece] for piece in pieces])
        line = [candidate_segment] if candidate_segment["text"] else []
    if line:
        lines.append(_trim_segments(line))
    return _move_leading_punctuation_segments_to_previous_line([line for line in lines if line])


def _translation_highlight_layout(draw, text: str, highlight_text: str, width: int, max_lines: int = 2):
    max_width = width * .86
    segments = _translation_segments(text, highlight_text)
    best = None
    for size in range(max(26, int(width * .043)), max(22, int(width * .032)), -2):
        font = _font(size, True, cjk=True)
        lines = _wrap_translation_segments(draw, segments, font, max_width)
        if not best or len(lines) < len(best[1]):
            best = (font, lines)
        if len(lines) <= max_lines:
            return font, lines
    if best:
        return best
    font = _font(max(22, int(width * .032)), True, cjk=True)
    return font, _wrap_translation_segments(draw, segments, font, max_width)


def _draw_translation(draw, width: int, y: int, text: str, highlight_text: str = ""):
    font, lines = _translation_highlight_layout(draw, text, highlight_text, width) if highlight_text else _translation_layout(draw, text, width)
    line_height = int(font.size * 1.35)
    highlight_padding_x, highlight_padding_y, highlight_radius, highlight_outline = _translation_highlight_padding(font)
    for index, line in enumerate(lines):
        if isinstance(line, list):
            text_width = _translation_line_width(draw, line, font)
            x = (width - text_width) / 2
            for segment in line:
                text_x = x + highlight_padding_x if segment["answer"] else x
                if segment["answer"]:
                    box = draw.textbbox((text_x, y + index * line_height), segment["text"], font=font)
                    draw.rounded_rectangle(
                        (
                            box[0] - highlight_padding_x,
                            box[1] - highlight_padding_y,
                            box[2] + highlight_padding_x,
                            box[3] + highlight_padding_y,
                        ),
                        radius=highlight_radius,
                        fill="#FFF4B8",
                        outline="#F0B429",
                        width=highlight_outline,
                    )
                fill = "#B8322B" if segment["answer"] else "#1D4E89"
                draw.text((text_x, y + index * line_height), segment["text"], fill=fill, font=font)
                x += _translation_segment_width(draw, segment, font)
        else:
            text_width = _text_width(draw, line, font)
            draw.text(((width - text_width) / 2, y + index * line_height), line, fill="#1D4E89", font=font)
    return y + len(lines) * line_height


def _translation_height(draw, width: int, text: str, highlight_text: str = "") -> int:
    font, lines = _translation_highlight_layout(draw, text, highlight_text, width) if highlight_text else _translation_layout(draw, text, width)
    return len(lines) * int(font.size * 1.35)


def _sentence_y_for_region(draw, width: int, height: int, question: dict, image_bottom: int, answer_visible: bool) -> int:
    sentence_height = _sentence_block_height(draw, width, question, answer_visible)
    translation_gap = max(14, int(height * .012))
    translation_height = _translation_height(draw, width, question["supporting_translation"], question.get("supporting_translation_answer", ""))
    block_height = sentence_height + translation_gap + translation_height
    region_top = image_bottom
    region_bottom = _countdown_top(width, height)
    minimum_gap = max(24, int(height * .018))
    centered_gap = (region_bottom - region_top - block_height) / 2
    return int(region_top + max(minimum_gap, centered_gap))


def _visual_region(width: int, height: int) -> tuple[int, int, int, int]:
    return int(width * .82), int(height * .49), (width - int(width * .82)) // 2, int(height * .045)


def _add_beep_tone(samples: list[float], sample_rate: int, start: float, frequency: float, duration: float, amplitude: float, harmonic: float = 0.0) -> None:
    start_sample = int(start * sample_rate)
    total = int(duration * sample_rate)
    attack = max(1, int(0.005 * sample_rate))
    hold = int(0.055 * sample_rate)
    release = max(1, total - hold)
    for index in range(total):
        target = start_sample + index
        if target >= len(samples):
            break
        if index < attack:
            envelope = index / attack
        elif index > hold:
            envelope = max(0.0, 1.0 - (index - hold) / release)
        else:
            envelope = 1.0
        angle = 2 * math.pi * frequency * index / sample_rate
        value = math.sin(angle) + harmonic * math.sin(angle * 2)
        samples[target] += amplitude * envelope * value


def _add_echo(samples: list[float], sample_rate: int, delay: float, decay: float) -> None:
    original = samples[:]
    offset = int(delay * sample_rate)
    for index, value in enumerate(original[:-offset]):
        samples[index + offset] += value * decay


def _write_countdown_beep(path: Path, duration: float) -> None:
    sample_rate = 48_000
    samples = [0.0] * int(duration * sample_rate)
    _add_beep_tone(samples, sample_rate, 0.0, 118, 0.26, 0.22)
    _add_beep_tone(samples, sample_rate, 0.018, 760, 0.18, 0.39, 0.18)
    _add_beep_tone(samples, sample_rate, 0.018, 1520, 0.18, 0.07)
    _add_echo(samples, sample_rate, 0.105, 0.16)
    _add_echo(samples, sample_rate, 0.210, 0.08)
    peak = max(0.001, max(abs(sample) for sample in samples))
    scale = min(1.0, 0.9 / peak)
    with wave.open(str(path), "wb") as file:
        file.setnchannels(1)
        file.setsampwidth(2)
        file.setframerate(sample_rate)
        frames = bytearray()
        for sample in samples:
            value = max(-1.0, min(1.0, sample * scale))
            frames.extend(struct.pack("<h", int(value * 32767)))
        file.writeframes(frames)


def _cover_image(source: Image.Image, size: tuple[int, int]) -> Image.Image:
    target_w, target_h = size
    source = source.convert("RGB")
    scale = max(target_w / source.width, target_h / source.height)
    resized = source.resize(
        (max(1, round(source.width * scale)), max(1, round(source.height * scale))),
        Image.Resampling.LANCZOS,
    )
    left = max(0, (resized.width - target_w) // 2)
    top = max(0, (resized.height - target_h) // 2)
    return resized.crop((left, top, left + target_w, top + target_h))


def _background_color(rgb: Image.Image) -> tuple[int, int, int]:
    width, height = rgb.size
    corners = [
        rgb.getpixel((0, 0)),
        rgb.getpixel((width - 1, 0)),
        rgb.getpixel((0, height - 1)),
        rgb.getpixel((width - 1, height - 1)),
    ]
    return tuple(sorted(color[index] for color in corners)[len(corners) // 2] for index in range(3))


def _color_distance(color: tuple[int, int, int], background: tuple[int, int, int]) -> float:
    return sum((color[index] - background[index]) ** 2 for index in range(3)) ** 0.5


def _color_saturation(color: tuple[int, int, int]) -> int:
    return max(color) - min(color)


def _connected_background_mask(rgb: Image.Image, distance_threshold: float = 30, saturation_threshold: int = 12) -> Image.Image:
    width, height = rgb.size
    background = _background_color(rgb)
    pixels = rgb.load()
    mask = Image.new("L", (width, height), 255)
    mask_pixels = mask.load()
    visited = bytearray(width * height)
    stack = []

    def enqueue(x: int, y: int) -> None:
        offset = y * width + x
        if not visited[offset]:
            visited[offset] = 1
            stack.append((x, y))

    for x in range(width):
        enqueue(x, 0); enqueue(x, height - 1)
    for y in range(height):
        enqueue(0, y); enqueue(width - 1, y)

    while stack:
        x, y = stack.pop()
        color = pixels[x, y]
        if _color_distance(color, background) > distance_threshold or _color_saturation(color) > saturation_threshold:
            continue
        mask_pixels[x, y] = 0
        for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
            if 0 <= nx < width and 0 <= ny < height:
                enqueue(nx, ny)
    return mask


def _fragmented_low_contrast_cutout_risk(rgb: Image.Image, mask: Image.Image, distance_threshold: float = 30, saturation_threshold: int = 12) -> bool:
    width, height = rgb.size
    total = width * height
    background = _background_color(rgb)
    rgb_pixels = rgb.load()
    mask_pixels = mask.load()
    visible_pixels = 0
    ambiguous_removed_pixels = 0
    for y in range(height):
        for x in range(width):
            alpha = mask_pixels[x, y]
            if alpha > 32:
                visible_pixels += 1
                continue
            color = rgb_pixels[x, y]
            distance = _color_distance(color, background)
            if 4 < distance <= distance_threshold and _color_saturation(color) <= saturation_threshold:
                ambiguous_removed_pixels += 1
    return visible_pixels < total * 0.035 and ambiguous_removed_pixels > total * 0.12


def _low_contrast_subject_bbox(rgb: Image.Image) -> tuple[int, int, int, int] | None:
    width, height = rgb.size
    total = width * height
    background = _background_color(rgb)
    pixels = rgb.load()
    mask = Image.new("L", (width, height), 0)
    mask_pixels = mask.load()
    foreground_pixels = 0
    for y in range(height):
        for x in range(width):
            color = pixels[x, y]
            distance = _color_distance(color, background)
            saturation = _color_saturation(color)
            if distance > 5 or saturation > 14:
                mask_pixels[x, y] = 255
                foreground_pixels += 1
    if foreground_pixels < total * 0.004:
        return None
    mask = mask.filter(ImageFilter.MaxFilter(3)).filter(ImageFilter.MedianFilter(3))
    bbox = _dominant_mask_bbox(mask)
    if not bbox:
        return None
    left, top, right, bottom = bbox
    bbox_area = max(1, (right - left) * (bottom - top))
    if bbox_area < total * 0.01:
        return None
    if right - left >= width * 0.96 and bottom - top >= height * 0.96:
        return None
    return bbox


def _alpha_content_bbox(alpha: Image.Image) -> tuple[int, int, int, int] | None:
    mask = alpha.point(lambda value: 255 if value > 32 else 0)
    bbox = _dominant_mask_bbox(mask)
    if bbox:
        return bbox
    return alpha.point(lambda value: 255 if value > 8 else 0).getbbox()


def _content_bbox(source: Image.Image) -> tuple[int, int, int, int] | None:
    image = source.convert("RGBA")
    alpha = image.getchannel("A")
    if alpha.getextrema()[0] < 255:
        alpha_bbox = _alpha_content_bbox(alpha)
    else:
        alpha_bbox = None
    if alpha_bbox and alpha_bbox != (0, 0, image.width, image.height):
        return alpha_bbox

    rgb = image.convert("RGB")
    mask = _connected_background_mask(rgb)
    if _fragmented_low_contrast_cutout_risk(rgb, mask):
        return _low_contrast_subject_bbox(rgb)
    return _dominant_mask_bbox(mask)


def _dominant_mask_bbox(mask: Image.Image) -> tuple[int, int, int, int] | None:
    width, height = mask.size
    pixels = mask.load()
    visited = bytearray(width * height)
    components = []

    def offset(x: int, y: int) -> int:
        return y * width + x

    for start_y in range(height):
        for start_x in range(width):
            start_offset = offset(start_x, start_y)
            if visited[start_offset] or not pixels[start_x, start_y]:
                continue
            stack = [(start_x, start_y)]
            visited[start_offset] = 1
            left = right = start_x
            top = bottom = start_y
            area = 0
            while stack:
                x, y = stack.pop()
                area += 1
                left = min(left, x); right = max(right, x)
                top = min(top, y); bottom = max(bottom, y)
                for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
                    if nx < 0 or ny < 0 or nx >= width or ny >= height:
                        continue
                    next_offset = offset(nx, ny)
                    if not visited[next_offset] and pixels[nx, ny]:
                        visited[next_offset] = 1
                        stack.append((nx, ny))
            components.append({"area": area, "bbox": (left, top, right + 1, bottom + 1)})

    if not components:
        return None
    primary = max(components, key=lambda item: item["area"])
    primary_area = primary["area"]
    pl, pt, pr, pb = primary["bbox"]
    pcx = (pl + pr) / 2
    pcy = (pt + pb) / 2
    keep = [primary]
    near_distance = max(pr - pl, pb - pt) * 0.85
    for component in components:
        if component is primary or component["area"] < primary_area * 0.08:
            continue
        left, top, right, bottom = component["bbox"]
        cx = (left + right) / 2
        cy = (top + bottom) / 2
        if math.hypot(cx - pcx, cy - pcy) <= near_distance:
            keep.append(component)
    left = min(component["bbox"][0] for component in keep)
    top = min(component["bbox"][1] for component in keep)
    right = max(component["bbox"][2] for component in keep)
    bottom = max(component["bbox"][3] for component in keep)
    return left, top, right, bottom


def _crop_to_content(source: Image.Image, padding_ratio: float = 0.08) -> Image.Image:
    bbox = _content_bbox(source)
    if not bbox:
        return source
    left, top, right, bottom = bbox
    width, height = source.size
    pad = max(8, round(max(right - left, bottom - top) * padding_ratio))
    left = max(0, left - pad)
    top = max(0, top - pad)
    right = min(width, right + pad)
    bottom = min(height, bottom + pad)
    if right - left >= width * 0.96 and bottom - top >= height * 0.96:
        return source
    return source.crop((left, top, right, bottom))


def _cutout_background(source: Image.Image) -> Image.Image:
    image = source.convert("RGBA")
    alpha = image.getchannel("A")
    if alpha.getbbox() and alpha.getbbox() != (0, 0, image.width, image.height):
        return image

    rgb = image.convert("RGB")
    mask = _connected_background_mask(rgb)
    alpha_min, alpha_max = mask.getextrema()
    if alpha_min >= 250 or alpha_max <= 16:
        return image
    if _fragmented_low_contrast_cutout_risk(rgb, mask):
        return image

    visible_pixels = sum(1 for value in mask.getdata() if value > 32)
    foreground_bbox = mask.point(lambda value: 255 if value > 32 else 0).getbbox()
    if foreground_bbox:
        left, top, right, bottom = foreground_bbox
        bbox_area = max(1, (right - left) * (bottom - top))
        foreground_density = visible_pixels / bbox_area
        if foreground_density < 0.12 and visible_pixels < image.width * image.height * 0.12:
            return image

    image.putalpha(mask)
    return image


def _paste_cutout(canvas: Image.Image, source: Image.Image, position: tuple[int, int]) -> None:
    alpha = source.getchannel("A")
    shadow = Image.new("RGBA", source.size, (23, 32, 51, 46))
    shadow.putalpha(alpha.filter(ImageFilter.GaussianBlur(max(3, round(source.width * .012)))))
    canvas.paste(shadow, (position[0] + max(2, round(source.width * .01)), position[1] + max(3, round(source.width * .014))), shadow)
    canvas.paste(source, position, source)


def _draw_watermark(draw, width: int, height: int, text: str) -> None:
    right = width - round(width * .04)
    bottom = height - round(height * .04)
    margin = round(width * .04)
    font_size = round(min(width * .028, height * .016))
    _, _, countdown_right, countdown_bottom = _countdown_box(width, height)

    for size in range(font_size, 0, -1):
        font = _font(size, cjk=not text.isascii())
        padding_x = max(3, round(size * .55))
        padding_y = max(2, round(size * .32))
        x0, y0, x1, y1 = draw.textbbox((0, 0), text, font=font)
        left = right - (x1 - x0) - 2 * padding_x
        top = bottom - (y1 - y0) - 2 * padding_y
        min_left = countdown_right + padding_x if top <= countdown_bottom else margin
        if left >= min_left:
            draw.rounded_rectangle((left, top, right, bottom), radius=padding_y, fill="#344557")
            draw.text((left + padding_x - x0, top + padding_y - y0), text, font=font, fill="white")
            return


def _frame(path: Path, params: dict, question: dict, state: str, countdown=None, progress=0.0):
    width, height = params["width"], params["height"]
    style = params["style"]; background = "#" + style["background_color"]
    canvas = Image.new("RGB", (width, height), background); draw = ImageDraw.Draw(canvas)
    with Image.open(question["image_path"]) as source:
        box_w, box_h, x, y = _visual_region(width, height)
        if question.get("image_presentation") == "photo":
            photo = _cover_image(source, (box_w, box_h))
            canvas.paste(photo, (x, y))
        else:
            source = _crop_to_content(_cutout_background(_crop_to_content(source)))
            source.thumbnail((box_w, box_h), Image.Resampling.LANCZOS)
            source_position = ((width - source.width) // 2, y + (box_h - source.height) // 2)
            _paste_cutout(canvas, source, source_position)
    image_bottom = y + box_h
    sentence_y = _sentence_y_for_region(draw, width, height, question, image_bottom, state == "answer")
    sentence_bottom = _draw_sentence(draw, width, sentence_y, question, state == "answer")
    _draw_translation(draw, width, _translation_y(sentence_bottom, height), question["supporting_translation"], question.get("supporting_translation_answer", ""))
    if countdown is not None:
        _draw_countdown(draw, width, height, countdown, progress)
    if watermark := style.get("watermark"):
        _draw_watermark(draw, width, height, watermark["text"])
    canvas.save(path, format="PNG", optimize=True)


def _pdf_page_size(width: int, height: int) -> tuple[int, int]:
    margin = max(72, int(width * .08))
    gap = max(36, int(width * .04))
    return width * 2 + margin * 2 + gap, height + margin * 2


def _write_side_by_side_pdf(path: Path, question_frames: list[Path], answer_frames: list[Path]) -> None:
    if len(question_frames) != len(answer_frames):
        raise VideoServiceError("PDF frame pairs are incomplete")
    if not question_frames:
        raise VideoServiceError("PDF requires at least one quiz question")

    pages = []
    try:
        for question_frame, answer_frame in zip(question_frames, answer_frames):
            with Image.open(question_frame) as question_image, Image.open(answer_frame) as answer_image:
                question_rgb = question_image.convert("RGB")
                answer_rgb = answer_image.convert("RGB")
                if question_rgb.size != answer_rgb.size:
                    raise VideoServiceError("PDF frame pair sizes do not match")
                frame_width, frame_height = question_rgb.size
                page_width, page_height = _pdf_page_size(frame_width, frame_height)
                margin = (page_height - frame_height) // 2
                gap = page_width - frame_width * 2 - margin * 2
                page = Image.new("RGB", (page_width, page_height), "white")
                page.paste(question_rgb, (margin, margin))
                page.paste(answer_rgb, (margin + frame_width + gap, margin))
                pages.append(page)
        pages[0].save(path, format="PDF", save_all=True, append_images=pages[1:])
    finally:
        for page in pages:
            page.close()


def _audio_track(ffmpeg: str, params: dict, timeline: list[dict], target: Path, duration: float, beep_path: Path | None = None):
    command = [
        ffmpeg,
        "-hide_banner",
        "-nostdin",
        "-y",
        "-f",
        "lavfi",
        "-t",
        f"{duration:.3f}",
        "-i",
        "anullsrc=channel_layout=mono:sample_rate=48000",
    ]
    filters = ["[0:a]anull[base]"]; labels = ["[base]"]; index = 1
    for event in timeline:
        if event["type"] == "audio":
            command.extend(["-i", event["path"]])
        else:
            beep = _BEEP_STYLES[event.get("strength", "light")]
            if beep_path is None:
                raise VideoServiceError("Countdown beep file is unavailable")
            command.extend(["-t", f"{beep['duration']:.2f}", "-i", str(beep_path)])
        delay = max(0, round(event["start"] * 1000)); label = f"a{index}"; filters.append(f"[{index}:a]aresample=48000,loudnorm=I=-18:LRA=11:TP=-1.5,adelay={delay}|{delay}[{label}]"); labels.append(f"[{label}]"); index += 1
    filters.append(
        f"{''.join(labels)}amix=inputs={len(labels)}:duration=first:normalize=0:dropout_transition=0,"
        f"alimiter=limit=0.95:attack=1:release=20,atrim=0:{duration:.3f}[out]"
    )
    command.extend(["-filter_complex", ";".join(filters), "-map", "[out]", "-c:a", "aac", "-b:a", "192k", str(target)])
    result = subprocess.run(command, capture_output=True, text=True, timeout=300, check=False)
    if result.returncode or not target.is_file(): raise VideoServiceError("Could not compose quiz audio: " + result.stderr[-1000:])


def prepare_vocabulary_quiz(ffmpeg: str, params: dict, check_cancelled=lambda: None) -> tuple[dict, list[str]]:
    working = Path(params["output_directory"]) / ".template"
    working.mkdir(parents=True, exist_ok=True)
    try:
        beep_path = working / "countdown-beep.wav"
        _write_countdown_beep(beep_path, _BEEP_STYLES["light"]["duration"])
        frames = []; durations = []; events = []; cursor = 0.0; tail = params["timing"]["speech_tail_seconds"]
        for qi, question in enumerate(params["questions"]):
            check_cancelled()
            try:
                q_audio = probe_audio_duration(ffmpeg, question["question_audio_path"])
                a_audio = probe_audio_duration(ffmpeg, question["answer_audio_path"])
            except VideoServiceError as error:
                raise InvalidQuizAsset("Could not read quiz audio") from error
            question_duration = max(params["timing"]["minimum_question_seconds"], q_audio + tail)
            answer_duration = max(params["timing"]["minimum_answer_seconds"], a_audio + tail)
            question_frame = working / f"{qi:02d}-question.png"; _frame(question_frame, params, question, "question"); frames.append(str(question_frame)); durations.append(question_duration); events.append({"type": "audio", "path": question["question_audio_path"], "start": cursor}); cursor += question_duration
            for value in (3, 2, 1):
                step_duration = 1.0
                animation_frames = max(6, round(min(params["fps"], 15) * step_duration))
                frame_duration = step_duration / animation_frames
                events.append({"type": "beep", "strength": "light", "start": cursor})
                for frame_index in range(animation_frames):
                    check_cancelled()
                    count_frame = working / f"{qi:02d}-count-{value}-{frame_index:02d}.png"
                    _frame(count_frame, params, question, "question", value, (frame_index + 1) / animation_frames)
                    frames.append(str(count_frame)); durations.append(frame_duration)
                cursor += step_duration
            answer_frame = working / f"{qi:02d}-answer.png"; _frame(answer_frame, params, question, "answer"); frames.append(str(answer_frame)); durations.append(answer_duration); events.append({"type": "audio", "path": question["answer_audio_path"], "start": cursor}); cursor += answer_duration
        check_cancelled()
        track = working / "timeline.m4a"; _audio_track(ffmpeg, params, events, track, cursor, beep_path)
        generic = {"image_paths": frames, "audio_path": str(track), "output_directory": params["output_directory"], "width": params["width"], "height": params["height"], "fps": params["fps"], "transition": "none", "transition_seconds": 0, "image_durations_seconds": durations, "subtitles": [], "subtitle_language": "eng", "background_color": params["style"]["background_color"]}
        return generic, [str(working)]
    except Exception:
        shutil.rmtree(working, ignore_errors=True)
        raise


def create_vocabulary_quiz_pdf(params: dict, check_cancelled=lambda: None) -> dict:
    output_directory = Path(params["output_directory"])
    output_directory.mkdir(parents=True, exist_ok=True)
    working = output_directory / ".quiz-pdf"
    working.mkdir(parents=True, exist_ok=True)
    pdf_path = output_directory / "quiz.pdf"
    try:
        question_frames = []
        answer_frames = []
        for qi, question in enumerate(params["questions"]):
            check_cancelled()
            question_frame = working / f"{qi:02d}-question.png"
            answer_frame = working / f"{qi:02d}-answer.png"
            _frame(question_frame, params, question, "question")
            _frame(answer_frame, params, question, "answer")
            question_frames.append(question_frame)
            answer_frames.append(answer_frame)
        check_cancelled()
        _write_side_by_side_pdf(pdf_path, question_frames, answer_frames)
        return {"path": pdf_path.name, "mime_type": "application/pdf", "size_bytes": pdf_path.stat().st_size}
    except Exception:
        pdf_path.unlink(missing_ok=True)
        raise
    finally:
        shutil.rmtree(working, ignore_errors=True)
