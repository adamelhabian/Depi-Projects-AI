# Validate generated questions
from dataclasses import dataclass


QUESTION_STARTERS_FOR_TF = (
    "which of the following",
    "what is",
    "what are",
    "how does",
    "how do",
    "why is",
    "why are",
    "who is",
    "describe",
    "explain",
    "identify",
)


@dataclass
class ValidationResult:
    valid_questions: list[dict]
    dropped_reasons: list[str]


def validate_questions(
    questions: list[dict],
    q_type: str,
    bilingual: bool = False,
) -> ValidationResult:
    valid: list[dict] = []
    dropped: list[str] = []

    for q in questions:
        if not isinstance(q, dict):
            dropped.append("Question must be a dictionary.")
            continue

        if bilingual:
            problem = _bilingual_problem(q, q_type)
            if problem:
                dropped.append(problem)
            else:
                valid.append(q)
            continue

        question_text = str(q.get("question", "")).strip()
        answer_text = str(q.get("answer", "")).strip()

        if not question_text or not answer_text:
            dropped.append("Empty question or answer field.")
            continue

        if q_type == "MCQ":
            options = q.get("options")
            required_keys = ("A", "B", "C", "D")

            if not isinstance(options, dict):
                dropped.append("Malformed MCQ: invalid options.")
                continue

            if not all(
                isinstance(options.get(key), str)
                and options[key].strip()
                for key in required_keys
            ):
                dropped.append("Malformed MCQ: missing or empty options.")
                continue

            if not any(
                answer_text.startswith(f"{key} -")
                for key in required_keys
            ):
                dropped.append("Malformed MCQ: invalid answer format.")
                continue

            valid.append(q)

        elif q_type == "True/False":
            lower_ans = answer_text.lower()
            is_valid_answer = (
                lower_ans.startswith("true")
                or lower_ans.startswith("false")
            )

            lower_q = question_text.lower()
            is_question_form = any(
                phrase in lower_q
                for phrase in QUESTION_STARTERS_FOR_TF
            )

            if is_valid_answer and not is_question_form:
                valid.append(q)
            else:
                dropped.append(
                    f"Malformed True/False question: {question_text[:60]}"
                )

        elif q_type == "Fill in the Blanks":
            if "______" in question_text:
                valid.append(q)
            else:
                dropped.append(
                    f"Malformed Fill-in-the-Blank: {question_text[:60]}"
                )

        else:
            valid.append(q)

    return ValidationResult(
        valid_questions=valid,
        dropped_reasons=dropped,
    )


def _text_pair(value) -> tuple[str, str] | None:
    """Return (en, ar) when value is {"en": str, "ar": str} with both filled."""
    if not isinstance(value, dict):
        return None
    en, ar = value.get("en"), value.get("ar")
    if not isinstance(en, str) or not isinstance(ar, str):
        return None
    en, ar = en.strip(), ar.strip()
    return (en, ar) if en and ar else None


def _bilingual_problem(q: dict, q_type: str) -> str | None:
    question = _text_pair(q.get("question"))
    answer = _text_pair(q.get("answer"))
    if not question or not answer:
        return "Missing English or Arabic question or answer."

    en_question = question[0]

    if q_type == "MCQ":
        options = q.get("options")
        if not isinstance(options, dict) or not all(
            _text_pair(options.get(key)) for key in ("A", "B", "C", "D")
        ):
            return "Malformed MCQ: each option needs English and Arabic text."
        if q.get("correct_option") not in ("A", "B", "C", "D"):
            return "Malformed MCQ: correct_option must be A, B, C or D."

    elif q_type == "True/False":
        en_answer, ar_answer = (text.lower() for text in answer)
        en_true = en_answer.startswith("true")
        if not (en_true or en_answer.startswith("false")):
            return f"Malformed True/False answer: {en_question[:60]}"
        ar_true = ar_answer.startswith("صح") or ar_answer.startswith("صحيح")
        ar_false = ar_answer.startswith("خطأ") or ar_answer.startswith("خطا")
        if (en_true and not ar_true) or (not en_true and not ar_false):
            return f"True/False answers disagree between languages: {en_question[:60]}"
        if any(phrase in en_question.lower() for phrase in QUESTION_STARTERS_FOR_TF):
            return f"Malformed True/False question: {en_question[:60]}"

    elif q_type == "Fill in the Blanks":
        if not all("______" in text for text in question):
            return f"Malformed Fill-in-the-Blank: {en_question[:60]}"

    return None
