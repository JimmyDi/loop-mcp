LEADING_PUNCTUATION = set("，。！？；：、,.!?;:)]}）】》”’")


def move_leading_punctuation_to_previous_line(lines: list[str]) -> list[str]:
    normalized = [line for line in lines if line]
    for index in range(1, len(normalized)):
        while normalized[index] and normalized[index][0] in LEADING_PUNCTUATION:
            normalized[index - 1] += normalized[index][0]
            normalized[index] = normalized[index][1:]
    return [line for line in normalized if line]
