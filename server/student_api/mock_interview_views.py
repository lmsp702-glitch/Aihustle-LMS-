from datetime import datetime, timezone
import json
import logging
import random
import time

from bson import ObjectId
from bson.errors import InvalidId
from django.conf import settings
from google import genai
from google.genai import types
from httpx import NetworkError, TimeoutException
from pymongo.errors import PyMongoError
from rest_framework import serializers, status
from rest_framework.parsers import JSONParser
from rest_framework.response import Response

from core.mongodb import collection
from student_api.views import StudentAPIView


logger = logging.getLogger(__name__)

DURATION_QUESTION_COUNTS = {
    "10": 6,
    "15": 10,
    "20": 13,
    "30": 20,
}
EXPERIENCE_LEVELS = ("fresher", "entry", "mid")
INTERVIEW_TYPES = ("technical", "behavioral", "mixed")
DIFFICULTIES = ("beginner", "intermediate", "advanced")
LANGUAGES = ("en", "fr")
ANSWER_MODES = ("voice", "text")
INTERVIEWER_EXPERIENCES = ("character", "voice")
INTERVIEWER_GENDERS = ("male", "female")

MOCK_INTERVIEW_SESSIONS_COLLECTION = "mock_interview_sessions"
GEMINI_MAX_RETRIES = 1
GEMINI_HTTP_TIMEOUT_MS = 60_000
GEMINI_RETRY_INITIAL_DELAY_SECONDS = 0.5
GEMINI_RETRY_MAX_DELAY_SECONDS = 3

_EXPERIENCE_DESCRIPTIONS = {
    "fresher": "Fresher (0 to 1 year, recent graduate or academic project exposure)",
    "entry": "Entry level (0 to 1 year of industry experience)",
    "mid": "Intermediate level (1 to 3 years of practical industry experience)",
}


class MockInterviewQuestionGenerationSerializer(serializers.Serializer):
    jobRole = serializers.CharField(min_length=2, max_length=120, trim_whitespace=True)
    experience = serializers.ChoiceField(choices=EXPERIENCE_LEVELS)
    interviewType = serializers.ChoiceField(choices=INTERVIEW_TYPES)
    difficulty = serializers.ChoiceField(choices=DIFFICULTIES)
    language = serializers.ChoiceField(choices=LANGUAGES, default="en")
    duration = serializers.ChoiceField(
        choices=tuple(DURATION_QUESTION_COUNTS.keys()),
        required=False,
    )
    questionCount = serializers.IntegerField(min_value=1, max_value=25, required=False)
    answerMode = serializers.ChoiceField(choices=ANSWER_MODES, required=False, default="text")
    interviewerExperience = serializers.ChoiceField(
        choices=INTERVIEWER_EXPERIENCES,
        required=False,
        default="character",
    )
    interviewerGender = serializers.ChoiceField(
        choices=INTERVIEWER_GENDERS,
        required=False,
        default="female",
    )

    def validate_jobRole(self, value):
        cleaned = " ".join(value.split())
        if len(cleaned) < 2:
            raise serializers.ValidationError("Provide a valid job role or position.")
        return cleaned

    def validate(self, attrs):
        duration = attrs.get("duration")
        if duration:
            attrs["questionCount"] = DURATION_QUESTION_COUNTS[duration]
        elif "questionCount" not in attrs:
            raise serializers.ValidationError(
                {"duration": "Select an interview duration or specify questionCount."}
            )
        return attrs


def _allowed_categories(interview_type):
    if interview_type == "technical":
        return ["technical"]
    if interview_type == "behavioral":
        return ["behavioral"]
    return ["technical", "behavioral"]


def _response_schema(interview_type, difficulty):
    categories = _allowed_categories(interview_type)
    return {
        "type": "OBJECT",
        "properties": {
            "questions": {
                "type": "ARRAY",
                "items": {
                    "type": "OBJECT",
                    "properties": {
                        "question": {"type": "STRING"},
                        "category": {"type": "STRING", "enum": categories},
                        "difficulty": {"type": "STRING", "enum": [difficulty]},
                        "focusArea": {"type": "STRING"},
                        "followUpPrompt": {"type": "STRING"},
                    },
                    "required": [
                        "question",
                        "category",
                        "difficulty",
                        "focusArea",
                        "followUpPrompt",
                    ],
                },
            },
        },
        "required": ["questions"],
    }


def _build_interview_prompt(data):
    job_role = data["jobRole"]
    experience_text = _EXPERIENCE_DESCRIPTIONS[data["experience"]]
    interview_type = data["interviewType"]
    difficulty = data["difficulty"]
    language = data["language"]
    question_count = data["questionCount"]
    language_name = "French" if language == "fr" else "English"

    if interview_type == "technical":
        type_instruction = (
            "All questions must have category 'technical' and assess practical role knowledge, "
            "concepts, problem-solving, architecture, or real-world debugging."
        )
    elif interview_type == "behavioral":
        type_instruction = (
            "All questions must have category 'behavioral' and assess workplace collaboration, "
            "ownership, conflict resolution, communication, and adaptability using situational prompts."
        )
    else:
        type_instruction = (
            "Balance the set cleanly across 'technical' and 'behavioral' categories "
            "(include at least one of each when generating 2 or more questions)."
        )

    return (
        "You are an experienced technical and career interviewer designing a realistic mock interview.\n"
        f"Target job role: {job_role}\n"
        f"Candidate experience level: {experience_text}\n"
        f"Interview type: {interview_type}\n"
        f"Difficulty: {difficulty}\n"
        f"Number of questions: {question_count}\n\n"
        "Requirements:\n"
        f"- Generate exactly {question_count} distinct, realistic interview questions.\n"
        f"- {type_instruction}\n"
        f"- Match every question strictly to {difficulty} difficulty and the candidate's experience level.\n"
        f"- Set each item's 'difficulty' field to '{difficulty}'.\n"
        "- Provide a short 'focusArea' topic label (2 to 5 words) and one concise 'followUpPrompt' an interviewer could ask next.\n"
        f"- Write every 'question', 'focusArea', and 'followUpPrompt' in natural, professional {language_name}.\n"
        "- Keep questions clear, direct, and free of numbering prefixes (such as '1.' or 'Q1:')."
    )


def _is_retryable_gemini_error(exc):
    return (
        isinstance(exc, (NetworkError, TimeoutException, TimeoutError))
        or getattr(exc, "code", None) in {429, 500, 502, 503, 504}
    )


def _sleep_before_retry(attempt, model):
    ceiling = min(
        GEMINI_RETRY_INITIAL_DELAY_SECONDS * (2 ** attempt),
        GEMINI_RETRY_MAX_DELAY_SECONDS,
    )
    delay = random.uniform(0, ceiling)
    logger.info(
        "Gemini mock interview generation for model %s failed transiently; retrying in %.2f seconds.",
        model,
        delay,
    )
    time.sleep(delay)


def _generate_with_retries(client, model, prompt, config, max_retries=GEMINI_MAX_RETRIES):
    for attempt in range(max_retries + 1):
        try:
            return client.models.generate_content(
                model=model,
                contents=prompt,
                config=config,
            )
        except Exception as exc:
            if not _is_retryable_gemini_error(exc) or attempt == max_retries:
                raise
            _sleep_before_retry(attempt, model)


def _generate_questions_with_gemini(data):
    prompt = _build_interview_prompt(data)
    schema = _response_schema(data["interviewType"], data["difficulty"])
    max_output_tokens = min(8192, max(1024, data["questionCount"] * 260))

    client = genai.Client(
        api_key=settings.GEMINI_API_KEY,
        http_options=types.HttpOptions(
            timeout=GEMINI_HTTP_TIMEOUT_MS,
            retry_options=types.HttpRetryOptions(attempts=1),
        ),
    )
    try:
        models = [settings.GEMINI_MODEL]
        fallback_model = settings.GEMINI_FALLBACK_MODEL
        if fallback_model and fallback_model not in models:
            models.append(fallback_model)

        for index, model in enumerate(models):
            thinking_level = (
                types.ThinkingLevel.MINIMAL
                if model == "gemini-3.5-flash-lite"
                else types.ThinkingLevel.LOW
            )
            config = types.GenerateContentConfig(
                response_mime_type="application/json",
                response_schema=schema,
                temperature=0.4,
                max_output_tokens=max_output_tokens,
                thinking_config=types.ThinkingConfig(
                    thinking_level=thinking_level,
                ),
            )
            try:
                response = _generate_with_retries(client, model, prompt, config)
                return response.text, model
            except Exception as model_error:
                if (
                    index + 1 >= len(models)
                    or getattr(model_error, "code", None) not in {500, 502, 503}
                ):
                    raise
                logger.warning(
                    "Gemini mock interview generation is switching from model %s to fallback model %s.",
                    model,
                    models[index + 1],
                )
    finally:
        client.close()


def _validated_questions(response_text, data):
    try:
        payload = json.loads(response_text)
    except (TypeError, json.JSONDecodeError) as exc:
        raise ValueError("Gemini returned invalid JSON.") from exc

    raw_questions = payload.get("questions") if isinstance(payload, dict) else None
    if not isinstance(raw_questions, list) or len(raw_questions) != data["questionCount"]:
        raise ValueError("Gemini returned an unexpected number of interview questions.")

    allowed_categories = set(_allowed_categories(data["interviewType"]))
    validated = []
    for index, item in enumerate(raw_questions):
        if not isinstance(item, dict):
            raise ValueError("Gemini returned an invalid interview question entry.")
        question = item.get("question")
        category = item.get("category")
        difficulty = item.get("difficulty")
        focus_area = item.get("focusArea")
        follow_up = item.get("followUpPrompt", "")
        if (
            not isinstance(question, str)
            or not question.strip()
            or len(question) > 2000
            or category not in allowed_categories
            or difficulty not in DIFFICULTIES
            or not isinstance(focus_area, str)
            or not focus_area.strip()
            or len(focus_area) > 160
            or not isinstance(follow_up, str)
            or len(follow_up) > 1000
        ):
            raise ValueError("Gemini returned an interview question with invalid fields.")

        validated.append({
            "id": f"q-{index + 1}",
            "order": index + 1,
            "question": question.strip(),
            "category": category,
            "difficulty": data["difficulty"],
            "focusArea": focus_area.strip(),
            "followUpPrompt": follow_up.strip(),
        })
    return validated


def _generation_error_response(exc):
    error_code = getattr(exc, "code", None)
    if error_code == 429:
        return Response(
            {"message": "AI question generation quota or rate limit was reached. Please wait briefly and try again."},
            status=status.HTTP_429_TOO_MANY_REQUESTS,
        )
    if error_code == 504 or isinstance(exc, (TimeoutException, TimeoutError)):
        return Response(
            {"message": "Interview question generation timed out. Please try again."},
            status=status.HTTP_504_GATEWAY_TIMEOUT,
        )
    if error_code in {500, 502, 503} or isinstance(exc, NetworkError):
        return Response(
            {"message": "The AI interview service is temporarily unavailable. Please try again shortly."},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )
    if error_code in {401, 403}:
        return Response(
            {"message": "AI service credentials could not be verified on the server."},
            status=status.HTTP_502_BAD_GATEWAY,
        )
    if isinstance(exc, ValueError):
        return Response(
            {"message": "AI returned invalid interview questions. Please try again."},
            status=status.HTTP_502_BAD_GATEWAY,
        )
    return Response(
        {"message": "Interview questions could not be generated right now. Please try again."},
        status=status.HTTP_502_BAD_GATEWAY,
    )


def _public_session_payload(session_doc):
    return {
        "sessionId": str(session_doc["_id"]),
        "questionCount": session_doc["questionCount"],
        "language": session_doc["language"],
        "setup": {
            "jobRole": session_doc["jobRole"],
            "experience": session_doc["experience"],
            "interviewType": session_doc["interviewType"],
            "difficulty": session_doc["difficulty"],
            "language": session_doc["language"],
            "duration": session_doc.get("duration", ""),
            "answerMode": session_doc.get("answerMode", "text"),
            "interviewerExperience": session_doc.get("interviewerExperience", "character"),
            "interviewerGender": session_doc.get("interviewerGender", "female"),
        },
        "questions": session_doc.get("questions", []),
    }


class MockInterviewQuestionGenerationView(StudentAPIView):
    parser_classes = [JSONParser]

    def post(self, request):
        serializer = MockInterviewQuestionGenerationSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        if not settings.GEMINI_API_KEY:
            return Response(
                {"message": "AI mock interview generation is not configured. Set GEMINI_API_KEY on the server."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        data = serializer.validated_data
        try:
            response_text, model_used = _generate_questions_with_gemini(data)
            questions = _validated_questions(response_text, data)
        except Exception as exc:
            error_code = getattr(exc, "code", None)
            logger.warning(
                "Gemini mock interview generation failed (type=%s, code=%s).",
                type(exc).__name__,
                error_code if isinstance(error_code, int) else "unavailable",
            )
            return _generation_error_response(exc)

        now = datetime.now(timezone.utc)
        session_id = ObjectId()
        session_doc = {
            "_id": session_id,
            "studentId": str(request.user.id),
            "jobRole": data["jobRole"],
            "experience": data["experience"],
            "interviewType": data["interviewType"],
            "difficulty": data["difficulty"],
            "language": data["language"],
            "duration": data.get("duration", ""),
            "questionCount": data["questionCount"],
            "answerMode": data.get("answerMode", "text"),
            "interviewerExperience": data.get("interviewerExperience", "character"),
            "interviewerGender": data.get("interviewerGender", "female"),
            "model": model_used,
            "questions": questions,
            "status": "ready",
            "createdAt": now,
            "updatedAt": now,
        }
        try:
            collection(MOCK_INTERVIEW_SESSIONS_COLLECTION).insert_one(session_doc)
        except PyMongoError:
            logger.exception("Could not save generated mock interview session.")
            return Response(
                {"message": "Interview questions were generated, but the session could not be saved. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        return Response(_public_session_payload(session_doc), status=status.HTTP_201_CREATED)


class MockInterviewSessionDetailView(StudentAPIView):
    def get(self, request, session_id):
        try:
            object_id = ObjectId(str(session_id))
        except (InvalidId, TypeError):
            return Response(
                {"message": "Mock interview session not found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        try:
            session_doc = collection(MOCK_INTERVIEW_SESSIONS_COLLECTION).find_one(
                {"_id": object_id, "studentId": str(request.user.id)}
            )
        except PyMongoError:
            logger.exception("Could not load mock interview session.")
            return Response(
                {"message": "Could not load your mock interview session right now."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        if session_doc is None:
            return Response(
                {"message": "Mock interview session not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        return Response(_public_session_payload(session_doc), status=status.HTTP_200_OK)
