import math


DEFAULT_QUIZ_DURATION_MINUTES = 30
MIN_QUIZ_DURATION_MINUTES = 1
MAX_QUIZ_DURATION_MINUTES = 600


def normalize_quiz_duration_minutes(value):
    if isinstance(value, bool):
        return DEFAULT_QUIZ_DURATION_MINUTES
    try:
        numeric_value = float(value)
    except (TypeError, ValueError):
        return DEFAULT_QUIZ_DURATION_MINUTES
    if (
        not math.isfinite(numeric_value)
        or not numeric_value.is_integer()
        or not MIN_QUIZ_DURATION_MINUTES <= numeric_value <= MAX_QUIZ_DURATION_MINUTES
    ):
        return DEFAULT_QUIZ_DURATION_MINUTES
    return int(numeric_value)


def normalize_course_quiz_durations(course):
    changed = False

    def normalize(quiz):
        nonlocal changed
        if not isinstance(quiz, dict):
            return
        duration = normalize_quiz_duration_minutes(quiz.get("timeLimitMinutes"))
        if type(quiz.get("timeLimitMinutes")) is not int or quiz["timeLimitMinutes"] != duration:
            quiz["timeLimitMinutes"] = duration
            changed = True

    course_quizzes = course.get("quizzes")
    if isinstance(course_quizzes, list):
        for quiz in course_quizzes:
            normalize(quiz)

    modules = course.get("modules")
    for module in (modules if isinstance(modules, list) else []):
        if not isinstance(module, dict):
            continue
        normalize(module.get("quiz"))
        content_items = module.get("contentItems")
        for item in (content_items if isinstance(content_items, list) else []):
            if not isinstance(item, dict) or item.get("type") != "quiz":
                continue
            nested_quiz = item.get("quiz")
            normalize(nested_quiz if isinstance(nested_quiz, dict) else item)

    return changed
