# Exam generation prompts

DIFFICULTY_INSTRUCTIONS: dict[str, str] = {
    "Normal": (
        "Generate RECALL-LEVEL questions (Bloom's Taxonomy Level 1-2). "
        "Focus on direct facts, definitions, and basic comprehension from the text. "
        "A student who read the material once should answer correctly."
    ),
    "Difficult": (
        "Generate APPLICATION and ANALYSIS questions (Bloom's Taxonomy Level 3-4). "
        "Ask students to apply concepts, compare mechanisms, explain processes, "
        "and reason about cause-effect relationships. Requires thorough understanding."
    ),
    "Nightmare": (
        "Generate SYNTHESIS and EVALUATION questions (Bloom's Taxonomy Level 5-6). "
        "Require multi-step reasoning, cross-concept connections, critical judgment, "
        "and the ability to construct new arguments from the material. "
        "Only top-performing students should answer correctly."
    ),
}

QUESTION_TYPE_FORMATS: dict[str, str] = {
    "MCQ": (
    "Generate {n} multiple choice questions. "
    "Each question MUST have exactly 4 options labeled A, B, C, D. "
    "Only one option is correct. Make distractors plausible but clearly wrong. "
    "EVERY question must include the options field. "
    "The answer field MUST contain the correct option letter and its full text, "
    "formatted exactly as 'A - Correct answer text'."
    ),
    "True/False": (
        "Generate {n} True/False questions. "
        "Each question MUST be a statement that is clearly either True or False. "
        "Do NOT generate open-ended questions. "
        "The answer field MUST start with either 'True' or 'False'. "
        "Include a one-sentence justification after True/False in the answer field."
    ),
    "Short Answer": (
        "Generate {n} short answer questions requiring 2-3 sentence responses. "
        "Questions should start with: What, How, Why, Describe, or Identify."
    ),
    "Fill in the Blanks": (
        "Generate {n} fill-in-the-blank sentences from the context material. "
        "Use exactly one blank per sentence represented by '______'. "
        "The blank should replace a key term, concept, or value. "
        "The question MUST be a sentence with a blank, NOT an open-ended question."
    ),
    "Descriptive": (
        "Generate {n} descriptive questions requiring a full paragraph answer. "
        "Questions must start with: Explain, Discuss, Analyze, Evaluate, or Compare."
    ),
}

DEFAULT_MARKS_PER_TYPE: dict[str, int] = {
    "MCQ": 1,
    "True/False": 1,
    "Short Answer": 3,
    "Fill in the Blanks": 1,
    "Descriptive": 5,
}


def build_generation_prompts(
    context: str,
    q_type: str,
    difficulty: str,
    count: int,
    marks: int,
    bilingual: bool = False,
) -> tuple[str, str]:
    if difficulty not in DIFFICULTY_INSTRUCTIONS:
        raise ValueError(f"Unsupported difficulty '{difficulty}'. Choose from {list(DIFFICULTY_INSTRUCTIONS)}")
    if q_type not in QUESTION_TYPE_FORMATS:
        raise ValueError(f"Unsupported question type '{q_type}'. Choose from {list(QUESTION_TYPE_FORMATS)}")

    difficulty_instr = DIFFICULTY_INSTRUCTIONS[difficulty]
    type_instr = QUESTION_TYPE_FORMATS[q_type].format(n=count)

    if bilingual:
        return _build_bilingual_prompts(
            context, q_type, difficulty_instr, type_instr, count, marks
        )

    options_note = (
        '"options": {"A": "...", "B": "...", "C": "...", "D": "..."},'
        if q_type == "MCQ"
        else ""
    )

    system_prompt = f"""You are an expert university exam paper designer with 20 years of experience.

DIFFICULTY REQUIREMENT:
{difficulty_instr}

QUESTION TYPE REQUIREMENT:
{type_instr}

CRITICAL OUTPUT RULE:
Return ONLY a valid JSON object. No markdown formatting, no explanation, no preamble.
Exactly this structure:
{{
  "questions": [
    {{
      "question": "the question text here",
      {options_note}
      "answer": "the correct answer here",
      "marks": {marks}
    }}
  ]
}}

For non-MCQ types, do NOT include the options field.
Generate exactly {count} questions. All questions must be directly answerable from the context.
The marks field must always be {marks}. Do not change it."""

    user_prompt = f"Generate questions based ONLY on the following context:\n\n{context}"
    return system_prompt, user_prompt


BILINGUAL_TYPE_NOTES: dict[str, str] = {
    "MCQ": (
        'Set "correct_option" to the letter of the correct option (A, B, C or D). '
        'The "answer" field holds the full text of that option in both languages, without the letter.'
    ),
    "True/False": (
        'The English answer MUST start with "True" or "False"; '
        'the Arabic answer MUST start with "صح" or "خطأ" and agree with it. '
        "Follow it with a one-sentence justification."
    ),
    "Fill in the Blanks": (
        "Both the English and the Arabic sentence MUST contain exactly one blank written as '______'."
    ),
}


def _build_bilingual_prompts(
    context: str,
    q_type: str,
    difficulty_instr: str,
    type_instr: str,
    count: int,
    marks: int,
) -> tuple[str, str]:
    """Prompts that ask for every text field in English and Arabic together."""

    is_mcq = q_type == "MCQ"
    options_note = (
        '"options": {"A": {"en": "...", "ar": "..."}, "B": {"en": "...", "ar": "..."}, '
        '"C": {"en": "...", "ar": "..."}, "D": {"en": "...", "ar": "..."}},\n      '
        '"correct_option": "A",\n      '
        if is_mcq
        else ""
    )
    # The MCQ type text asks for 'A - text' answers; the bilingual format replaces that.
    type_text = type_instr.split(" The answer field")[0] if is_mcq else type_instr
    type_note = BILINGUAL_TYPE_NOTES.get(q_type, "")

    system_prompt = f"""You are an expert exam paper designer with 20 years of experience, writing for a bilingual (English and Arabic) school.

DIFFICULTY REQUIREMENT:
{difficulty_instr}

QUESTION TYPE REQUIREMENT:
{type_text}
{type_note}

LANGUAGE REQUIREMENT:
Write every text field twice: "en" in clear English and "ar" in Modern Standard Arabic.
The two versions must say the same thing. Keep numbers, units, formulas and symbols identical in both.
Use the source material's terminology; the source may be in either language.

CRITICAL OUTPUT RULE:
Return ONLY a valid JSON object. No markdown formatting, no explanation, no preamble.
Exactly this structure:
{{
  "questions": [
    {{
      "question": {{"en": "the question in English", "ar": "السؤال بالعربية"}},
      {options_note}"answer": {{"en": "the correct answer in English", "ar": "الإجابة الصحيحة بالعربية"}},
      "marks": {marks}
    }}
  ]
}}

{"" if is_mcq else 'Do NOT include "options" or "correct_option" fields.'}
Generate exactly {count} questions. All questions must be directly answerable from the context.
The marks field must always be {marks}. Do not change it."""

    user_prompt = f"Generate questions based ONLY on the following context:\n\n{context}"
    return system_prompt, user_prompt
