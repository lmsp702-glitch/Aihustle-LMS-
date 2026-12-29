from datetime import datetime, timedelta, timezone
import hashlib
import json
import logging
import math
import random
import time
import unicodedata
import uuid

from bson import ObjectId
from bson.errors import InvalidId
from django.conf import settings
from google import genai
from google.genai import types
from httpx import NetworkError, TimeoutException
from pymongo.errors import DuplicateKeyError, PyMongoError
from rest_framework import serializers, status
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response

from core.cloudinary_storage import (
    CloudinaryConfigurationError,
    CloudinaryStorageError,
    MediaValidationError,
    create_signed_mock_interview_recording_upload,
    create_signed_video_delivery_url,
    delete_media,
    get_media_metadata,
    upload_media,
)
from core.mongodb import collection
from student_api.views import StudentAPIView


logger = logging.getLogger(__name__)

DURATION_QUESTION_COUNTS = {
    "2": 2,
    "5": 4,
    "10": 6,
    "15": 10,
    "20": 13,
}
EXPERIENCE_LEVELS = ("fresher", "entry", "mid")
INTERVIEW_TYPES = ("technical", "behavioral", "mixed")
DIFFICULTIES = ("beginner", "intermediate", "advanced")
LANGUAGES = ("en", "fr")
ANSWER_MODES = ("voice", "text")
INTERVIEWER_EXPERIENCES = ("character", "voice")
INTERVIEWER_GENDERS = ("male", "female")

MOCK_INTERVIEW_SESSIONS_COLLECTION = "mock_interview_sessions"
MOCK_INTERVIEW_RECORDINGS_COLLECTION = "mock_interview_recordings"
GEMINI_MAX_RETRIES = 1
GEMINI_HTTP_TIMEOUT_MS = 60_000
GEMINI_RETRY_INITIAL_DELAY_SECONDS = 0.5
GEMINI_RETRY_MAX_DELAY_SECONDS = 3
MAX_RECORDING_DURATION_MS = 4 * 60 * 60 * 1000
MAX_RECORDINGS_PER_STUDENT = 100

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


def _call_gemini_structured(
    prompt,
    schema,
    *,
    max_output_tokens,
    temperature=0.4,
    log_label="generation",
):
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
                temperature=temperature,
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
                    "Gemini mock interview %s is switching from model %s to fallback model %s.",
                    log_label,
                    model,
                    models[index + 1],
                )
    finally:
        client.close()


def _generate_questions_with_gemini(data):
    prompt = _build_interview_prompt(data)
    schema = _response_schema(data["interviewType"], data["difficulty"])
    max_output_tokens = min(8192, max(1024, data["questionCount"] * 260))
    return _call_gemini_structured(
        prompt,
        schema,
        max_output_tokens=max_output_tokens,
        temperature=0.4,
        log_label="generation",
    )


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


def _format_iso_timestamp(value):
    if isinstance(value, datetime):
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value.isoformat()
    return None


def _session_expiration(session_doc):
    expires_at = session_doc.get("expiresAt")
    if not isinstance(expires_at, datetime):
        return None
    return expires_at.replace(tzinfo=timezone.utc) if expires_at.tzinfo is None else expires_at


def _session_is_expired(session_doc, now=None):
    expires_at = _session_expiration(session_doc)
    if expires_at is None or session_doc.get("status") == "completed":
        return False
    now = now or datetime.now(timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    return now >= expires_at


def _sanitize_submitted_answers_dict(raw_answers):
    if not isinstance(raw_answers, dict):
        return {}
    return {
        str(key): value
        for key, value in raw_answers.items()
        if isinstance(value, str)
    }


def _session_duration_seconds(session_doc, now=None):
    started_at = session_doc.get("startedAt") or session_doc.get("createdAt")
    if not isinstance(started_at, datetime):
        return None
    if started_at.tzinfo is None:
        started_at = started_at.replace(tzinfo=timezone.utc)
    completed_at = session_doc.get("completedAt")
    ended_at = completed_at if isinstance(completed_at, datetime) else now or datetime.now(timezone.utc)
    if ended_at.tzinfo is None:
        ended_at = ended_at.replace(tzinfo=timezone.utc)
    return max(0, int((ended_at - started_at).total_seconds()))


def _positive_finite_duration_seconds(value):
    if isinstance(value, bool):
        return None
    try:
        duration = float(value)
    except (OverflowError, TypeError, ValueError):
        return None
    return duration if math.isfinite(duration) and duration > 0 else None


def _public_session_payload(session_doc):
    evaluation = session_doc.get("evaluation")
    status_value = session_doc.get("status", "ready")
    server_now = datetime.now(timezone.utc)
    is_expired = _session_is_expired(session_doc, server_now)
    if status_value in {"ready", "in_progress"} and is_expired:
        status_value = "expired"
    recordings = session_doc.get("recordings", [])
    return {
        "sessionId": str(session_doc["_id"]),
        "status": status_value,
        "startedAt": _format_iso_timestamp(session_doc.get("startedAt")),
        "expiresAt": _format_iso_timestamp(session_doc.get("expiresAt")),
        "serverNow": _format_iso_timestamp(server_now),
        "isExpired": is_expired,
        "completedAt": _format_iso_timestamp(session_doc.get("completedAt")),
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
        "submittedAnswers": _sanitize_submitted_answers_dict(session_doc.get("submittedAnswers")),
        "draftAnswers": _sanitize_submitted_answers_dict(session_doc.get("draftAnswers")),
        "recordingCount": len(recordings) if isinstance(recordings, list) else 0,
        "recordedSegmentIndexes": [
            item["segmentIndex"]
            for item in recordings
            if isinstance(item, dict) and isinstance(item.get("segmentIndex"), int)
        ] if isinstance(recordings, list) else [],
        "recordingDurationSeconds": round(sum(
            item.get("duration", 0)
            for item in recordings
            if isinstance(item, dict) and isinstance(item.get("duration"), (int, float))
        ), 2) if isinstance(recordings, list) else 0,
        "hasEvaluation": isinstance(evaluation, dict),
    }


def _public_results_payload(session_doc):
    evaluation = session_doc.get("evaluation") or {}
    return {
        "sessionId": str(session_doc["_id"]),
        "status": session_doc.get("status", "completed"),
        "completedAt": _format_iso_timestamp(session_doc.get("completedAt")),
        "evaluatedAt": _format_iso_timestamp(evaluation.get("evaluatedAt") or session_doc.get("completedAt")),
        "language": session_doc.get("language", "en"),
        "questionCount": session_doc.get("questionCount", len(session_doc.get("questions", []))),
        "setup": {
            "jobRole": session_doc.get("jobRole", ""),
            "experience": session_doc.get("experience", ""),
            "interviewType": session_doc.get("interviewType", ""),
            "difficulty": session_doc.get("difficulty", ""),
            "language": session_doc.get("language", "en"),
            "duration": session_doc.get("duration", ""),
            "answerMode": session_doc.get("answerMode", "text"),
            "interviewerExperience": session_doc.get("interviewerExperience", "character"),
            "interviewerGender": session_doc.get("interviewerGender", "female"),
        },
        "overallScore": evaluation.get("overallScore", 0),
        "overallFeedback": evaluation.get("overallFeedback", ""),
        "strengths": evaluation.get("strengths", []),
        "areasForImprovement": evaluation.get("areasForImprovement", []),
        "recommendations": evaluation.get("recommendations", []),
        "questionEvaluations": evaluation.get("questionEvaluations", []),
    }


class MockInterviewAnswerSerializer(serializers.Serializer):
    questionId = serializers.CharField(min_length=1, max_length=80)
    answer = serializers.CharField(max_length=10000, allow_blank=True, trim_whitespace=False)


class MockInterviewRecordingSignatureSerializer(serializers.Serializer):
    segmentIndex = serializers.IntegerField(min_value=0, max_value=100)


class MockInterviewRecordingCompleteSerializer(serializers.Serializer):
    publicId = serializers.CharField(min_length=1, max_length=500)
    segmentIndex = serializers.IntegerField(min_value=0, max_value=100)
    mimeType = serializers.CharField(min_length=1, max_length=120)
    bytes = serializers.IntegerField(min_value=1, max_value=2 * 1024 * 1024 * 1024)
    durationMs = serializers.IntegerField(
        min_value=1,
        max_value=MAX_RECORDING_DURATION_MS,
        required=False,
    )
    uploadedDurationSeconds = serializers.FloatField(min_value=0.001, required=False)


class MockInterviewSubmissionSerializer(serializers.Serializer):
    answers = serializers.JSONField()
    language = serializers.ChoiceField(choices=LANGUAGES, required=False)

    def validate_answers(self, value):
        valid_ids = set(self.context.get("question_ids") or [])
        if not valid_ids:
            raise serializers.ValidationError("This interview session has no questions to evaluate.")

        normalized = {}
        if isinstance(value, dict):
            items = list(value.items())
        elif isinstance(value, list):
            items = []
            for entry in value:
                if not isinstance(entry, dict) or "questionId" not in entry or "answer" not in entry:
                    raise serializers.ValidationError(
                        "Each answer entry must include questionId and answer."
                    )
                items.append((entry["questionId"], entry["answer"]))
        else:
            raise serializers.ValidationError("Provide answers as a mapping of questionId to response text.")

        for question_id, answer_text in items:
            if not isinstance(question_id, str) or question_id not in valid_ids:
                raise serializers.ValidationError(f"Unknown interview question identifier: {question_id!r}.")
            if not isinstance(answer_text, str):
                raise serializers.ValidationError(f"Answer for {question_id} must be a text string.")
            if len(answer_text) > 10000:
                raise serializers.ValidationError(f"Answer for {question_id} exceeds the maximum length of 10,000 characters.")
            normalized[question_id] = answer_text.strip()

        ordered_answers = {
            qid: normalized.get(qid, "")
            for qid in self.context.get("question_ids", [])
        }
        if not any(answer.strip() for answer in ordered_answers.values()) and not self.context.get("allow_empty"):
            raise serializers.ValidationError(
                "Please answer at least one interview question before completing the interview."
            )
        return ordered_answers


def _evaluation_response_schema(question_ids):
    return {
        "type": "OBJECT",
        "properties": {
            "overallScore": {"type": "INTEGER"},
            "overallFeedback": {"type": "STRING"},
            "strengths": {
                "type": "ARRAY",
                "items": {"type": "STRING"},
            },
            "areasForImprovement": {
                "type": "ARRAY",
                "items": {"type": "STRING"},
            },
            "recommendations": {
                "type": "ARRAY",
                "items": {"type": "STRING"},
            },
            "questionEvaluations": {
                "type": "ARRAY",
                "items": {
                    "type": "OBJECT",
                    "properties": {
                        "questionId": {"type": "STRING", "enum": list(question_ids)},
                        "score": {"type": "INTEGER"},
                        "qualityAndRelevance": {"type": "STRING"},
                        "technicalAccuracy": {"type": "STRING"},
                        "detailedFeedback": {"type": "STRING"},
                        "whatWasGood": {
                            "type": "ARRAY",
                            "items": {"type": "STRING"},
                        },
                        "whatCouldBeImproved": {
                            "type": "ARRAY",
                            "items": {"type": "STRING"},
                        },
                        "suggestedBetterAnswer": {"type": "STRING"},
                    },
                    "required": [
                        "questionId",
                        "score",
                        "qualityAndRelevance",
                        "technicalAccuracy",
                        "detailedFeedback",
                        "whatWasGood",
                        "whatCouldBeImproved",
                        "suggestedBetterAnswer",
                    ],
                },
            },
        },
        "required": [
            "overallScore",
            "overallFeedback",
            "strengths",
            "areasForImprovement",
            "recommendations",
            "questionEvaluations",
        ],
    }


def _build_evaluation_prompt(session_doc, submitted_answers, evaluation_language=None):
    language = evaluation_language or session_doc.get("language", "en")
    language_name = "French" if language == "fr" else "English"
    experience = session_doc.get("experience", "fresher")
    experience_text = _EXPERIENCE_DESCRIPTIONS.get(experience, experience)
    questions = session_doc.get("questions", [])

    qa_sections = []
    for index, q in enumerate(questions, start=1):
        qid = q["id"]
        answer = submitted_answers.get(qid, "").strip()
        answer_block = answer if answer else "[No answer provided]"
        qa_sections.append(
            f"Question {index} (id: {qid}, category: {q.get('category', 'mixed')}, focusArea: {q.get('focusArea', '')}):\n"
            f"Prompt: {q.get('question', '')}\n"
            f"Candidate Answer: {answer_block}"
        )

    qa_payload = "\n\n".join(qa_sections)
    return (
        "You are a senior hiring manager and technical interview evaluator reviewing a completed mock interview.\n"
        f"Target job role: {session_doc.get('jobRole', '')}\n"
        f"Candidate experience level: {experience_text}\n"
        f"Interview type: {session_doc.get('interviewType', 'mixed')}\n"
        f"Difficulty: {session_doc.get('difficulty', 'intermediate')}\n\n"
        "Evaluation Rules:\n"
        f"- Evaluate every single question ({len(questions)} total) and return one entry in 'questionEvaluations' per questionId.\n"
        "- Score each answer from 0 to 100 based on accuracy, depth, relevance, and clarity for the target role and experience level.\n"
        "- If a candidate answer is '[No answer provided]', give a score of 0, note clearly that no response was provided, and still provide helpful improvement guidance and a strong 'suggestedBetterAnswer'.\n"
        "- Compute an overall interview score ('overallScore') from 0 to 100 consistent with the individual question performances.\n"
        "- For every question provide: 'qualityAndRelevance', 'technicalAccuracy', 'detailedFeedback', non-empty 'whatWasGood' bullets, non-empty 'whatCouldBeImproved' bullets, and a realistic 'suggestedBetterAnswer'.\n"
        "- Provide an executive 'overallFeedback' summary plus concise lists of 'strengths', 'areasForImprovement', and actionable 'recommendations'.\n"
        f"- Write every single text field (feedback, assessments, lists, and suggested answers) in natural, professional {language_name}.\n\n"
        f"Interview Transcript:\n{qa_payload}"
    )


def _evaluate_interview_with_gemini(session_doc, submitted_answers, evaluation_language=None):
    questions = session_doc.get("questions", [])
    question_ids = [q["id"] for q in questions]
    prompt = _build_evaluation_prompt(
        session_doc,
        submitted_answers,
        evaluation_language=evaluation_language,
    )
    schema = _evaluation_response_schema(question_ids)
    max_output_tokens = min(16384, max(2048, len(questions) * 450 + 600))
    return _call_gemini_structured(
        prompt,
        schema,
        max_output_tokens=max_output_tokens,
        temperature=0.3,
        log_label="evaluation",
    )


def _validate_score(value, field_name):
    if isinstance(value, bool) or not isinstance(value, int) or value < 0 or value > 100:
        raise ValueError(f"Gemini returned an invalid score for {field_name}.")
    return value


def _validate_non_empty_text(value, field_name, max_length=4000):
    if not isinstance(value, str) or not value.strip() or len(value) > max_length:
        raise ValueError(f"Gemini returned invalid text for {field_name}.")
    return value.strip()


def _validate_string_list(value, field_name, max_items=8, max_length=600):
    if not isinstance(value, list) or len(value) == 0 or len(value) > max_items:
        raise ValueError(f"Gemini returned an invalid list for {field_name}.")
    cleaned = []
    for item in value:
        if not isinstance(item, str) or not item.strip() or len(item) > max_length:
            raise ValueError(f"Gemini returned an invalid entry in {field_name}.")
        cleaned.append(item.strip())
    return cleaned


def _validated_evaluation(response_text, session_doc, submitted_answers, evaluated_at):
    try:
        payload = json.loads(response_text)
    except (TypeError, json.JSONDecodeError) as exc:
        raise ValueError("Gemini returned invalid JSON evaluation output.") from exc

    if not isinstance(payload, dict):
        raise ValueError("Gemini returned a malformed evaluation object.")

    overall_score = _validate_score(payload.get("overallScore"), "overallScore")
    overall_feedback = _validate_non_empty_text(payload.get("overallFeedback"), "overallFeedback")
    strengths = _validate_string_list(payload.get("strengths"), "strengths")
    areas_for_improvement = _validate_string_list(payload.get("areasForImprovement"), "areasForImprovement")
    recommendations = _validate_string_list(payload.get("recommendations"), "recommendations")

    questions = session_doc.get("questions", [])
    raw_evaluations = payload.get("questionEvaluations")
    if not isinstance(raw_evaluations, list) or len(raw_evaluations) != len(questions):
        raise ValueError("Gemini returned an unexpected number of question evaluations.")

    by_question_id = {}
    expected_ids = {q["id"] for q in questions}
    for entry in raw_evaluations:
        if not isinstance(entry, dict):
            raise ValueError("Gemini returned an invalid question evaluation entry.")
        qid = entry.get("questionId")
        if not isinstance(qid, str) or qid not in expected_ids or qid in by_question_id:
            raise ValueError("Gemini returned mismatched or duplicate questionId entries.")
        by_question_id[qid] = {
            "score": _validate_score(entry.get("score"), f"{qid}.score"),
            "qualityAndRelevance": _validate_non_empty_text(
                entry.get("qualityAndRelevance"),
                f"{qid}.qualityAndRelevance",
                max_length=1500,
            ),
            "technicalAccuracy": _validate_non_empty_text(
                entry.get("technicalAccuracy"),
                f"{qid}.technicalAccuracy",
                max_length=1500,
            ),
            "detailedFeedback": _validate_non_empty_text(
                entry.get("detailedFeedback"),
                f"{qid}.detailedFeedback",
                max_length=2500,
            ),
            "whatWasGood": _validate_string_list(entry.get("whatWasGood"), f"{qid}.whatWasGood"),
            "whatCouldBeImproved": _validate_string_list(
                entry.get("whatCouldBeImproved"),
                f"{qid}.whatCouldBeImproved",
            ),
            "suggestedBetterAnswer": _validate_non_empty_text(
                entry.get("suggestedBetterAnswer"),
                f"{qid}.suggestedBetterAnswer",
                max_length=3500,
            ),
        }

    ordered_evaluations = []
    for index, q in enumerate(questions):
        qid = q["id"]
        eval_item = by_question_id[qid]
        ordered_evaluations.append({
            "questionId": qid,
            "order": q.get("order", index + 1),
            "question": q.get("question", ""),
            "category": q.get("category", ""),
            "difficulty": q.get("difficulty", ""),
            "focusArea": q.get("focusArea", ""),
            "submittedAnswer": submitted_answers.get(qid, ""),
            **eval_item,
        })

    return {
        "overallScore": overall_score,
        "overallFeedback": overall_feedback,
        "strengths": strengths,
        "areasForImprovement": areas_for_improvement,
        "recommendations": recommendations,
        "questionEvaluations": ordered_evaluations,
        "evaluatedAt": evaluated_at,
    }


def _evaluation_error_response(exc):
    error_code = getattr(exc, "code", None)
    if error_code == 429:
        return Response(
            {"message": "AI evaluation quota or rate limit was reached. Your answers are saved; please try again shortly."},
            status=status.HTTP_429_TOO_MANY_REQUESTS,
        )
    if error_code == 504 or isinstance(exc, (TimeoutException, TimeoutError)):
        return Response(
            {"message": "Interview evaluation timed out. Your answers are saved; please try again."},
            status=status.HTTP_504_GATEWAY_TIMEOUT,
        )
    if error_code in {500, 502, 503} or isinstance(exc, NetworkError):
        return Response(
            {"message": "The AI evaluation service is temporarily unavailable. Your answers are saved; please try again shortly."},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )
    if error_code in {401, 403}:
        return Response(
            {"message": "AI service credentials could not be verified on the server."},
            status=status.HTTP_502_BAD_GATEWAY,
        )
    if isinstance(exc, ValueError):
        return Response(
            {"message": "AI returned invalid evaluation output. Your answers are saved; please try again."},
            status=status.HTTP_502_BAD_GATEWAY,
        )
    return Response(
        {"message": "Interview answers could not be evaluated right now. Your answers are saved; please try again."},
        status=status.HTTP_502_BAD_GATEWAY,
    )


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


def _load_owned_session(request, session_id):
    try:
        object_id = ObjectId(str(session_id))
    except (InvalidId, TypeError):
        return None, Response(
            {"message": "Mock interview session not found."},
            status=status.HTTP_404_NOT_FOUND,
        )

    try:
        session_doc = collection(MOCK_INTERVIEW_SESSIONS_COLLECTION).find_one(
            {"_id": object_id, "studentId": str(request.user.id)}
        )
    except PyMongoError:
        logger.exception("Could not load mock interview session.")
        return None, Response(
            {"message": "Could not load your mock interview session right now."},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )

    if session_doc is None:
        return None, Response(
            {"message": "Mock interview session not found."},
            status=status.HTTP_404_NOT_FOUND,
        )
    return session_doc, None



class MockInterviewSessionDetailView(StudentAPIView):
    def get(self, request, session_id):
        session_doc, error_response = _load_owned_session(request, session_id)
        if error_response is not None:
            return error_response
        return Response(_public_session_payload(session_doc), status=status.HTTP_200_OK)


class MockInterviewSessionStartView(StudentAPIView):
    def post(self, request, session_id):
        session_doc, error_response = _load_owned_session(request, session_id)
        if error_response is not None:
            return error_response

        if session_doc.get("status") == "completed":
            return Response(
                {"message": "This mock interview has already been completed."},
                status=status.HTTP_409_CONFLICT,
            )
        if session_doc.get("startedAt") and session_doc.get("expiresAt"):
            return Response(_public_session_payload(session_doc), status=status.HTTP_200_OK)
        if session_doc.get("status") != "ready":
            return Response(
                {"message": "This interview cannot be started because its timing information is unavailable."},
                status=status.HTTP_409_CONFLICT,
            )

        duration = session_doc.get("duration")
        if duration not in DURATION_QUESTION_COUNTS:
            return Response(
                {"message": "The configured interview duration is unavailable for this session."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        started_at = datetime.now(timezone.utc)
        expires_at = started_at + timedelta(minutes=int(duration))
        sessions_collection = collection(MOCK_INTERVIEW_SESSIONS_COLLECTION)
        try:
            sessions_collection.update_one(
                {
                    "_id": session_doc["_id"],
                    "studentId": str(request.user.id),
                    "status": "ready",
                },
                {
                    "$set": {
                        "status": "in_progress",
                        "startedAt": started_at,
                        "expiresAt": expires_at,
                        "updatedAt": started_at,
                    }
                },
            )
            latest_doc, latest_error = _load_owned_session(request, session_id)
        except PyMongoError:
            logger.exception("Could not start mock interview session.")
            return Response(
                {"message": "The interview could not be started right now. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        if latest_error is not None:
            return latest_error
        if not latest_doc.get("startedAt") or not latest_doc.get("expiresAt"):
            return Response(
                {"message": "The interview timing could not be saved. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        return Response(_public_session_payload(latest_doc), status=status.HTTP_200_OK)


class MockInterviewRecordingSignatureView(StudentAPIView):
    parser_classes = [JSONParser]

    def post(self, request, session_id):
        session_doc, error_response = _load_owned_session(request, session_id)
        if error_response is not None:
            return error_response
        if not session_doc.get("startedAt") or session_doc.get("status") == "completed":
            return Response(
                {"message": "A recording cannot be uploaded for this interview session."},
                status=status.HTTP_409_CONFLICT,
            )

        serializer = MockInterviewRecordingSignatureSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        segment_index = serializer.validated_data["segmentIndex"]
        recordings = session_doc.get("recordings") or []
        if any(item.get("segmentIndex") == segment_index for item in recordings if isinstance(item, dict)):
            return Response({"alreadyUploaded": True}, status=status.HTTP_200_OK)
        current_pending = session_doc.get("pendingRecording") or {}
        if current_pending and current_pending.get("segmentIndex") != segment_index:
            return Response(
                {"message": "Another recording segment upload must finish before starting a new one."},
                status=status.HTTP_409_CONFLICT,
            )

        try:
            upload = create_signed_mock_interview_recording_upload(
                str(request.user.id),
                str(session_doc["_id"]),
                public_id=current_pending.get("publicId"),
            )
        except MediaValidationError as exc:
            return Response({"message": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        except (CloudinaryConfigurationError, CloudinaryStorageError) as exc:
            logger.warning("Could not sign mock interview recording upload: %s", exc)
            return Response(
                {"message": "Interview recording storage is not configured correctly."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        pending = {
            "publicId": upload["publicId"],
            "segmentIndex": segment_index,
            "createdAt": current_pending.get("createdAt") or datetime.now(timezone.utc),
        }
        try:
            collection(MOCK_INTERVIEW_SESSIONS_COLLECTION).update_one(
                {
                    "_id": session_doc["_id"],
                    "studentId": str(request.user.id),
                    "status": {"$ne": "completed"},
                },
                {"$set": {"pendingRecording": pending, "updatedAt": pending["createdAt"]}},
            )
        except PyMongoError:
            logger.exception("Could not persist pending mock interview recording upload.")
            return Response(
                {"message": "The recording upload could not be prepared. Please retry."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        return Response(upload, status=status.HTTP_200_OK)


class MockInterviewRecordingCompleteView(StudentAPIView):
    parser_classes = [JSONParser]

    def post(self, request, session_id):
        session_doc, error_response = _load_owned_session(request, session_id)
        if error_response is not None:
            return error_response

        raw_duration_ms = request.data.get("durationMs")
        logger.warning(
            "Mock interview recording duration received: raw=%r raw_type=%s expected_unit=milliseconds",
            raw_duration_ms,
            type(raw_duration_ms).__name__,
        )
        serializer = MockInterviewRecordingCompleteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        public_id = serializer.validated_data["publicId"]
        segment_index = serializer.validated_data["segmentIndex"]
        mime_type = serializer.validated_data["mimeType"].split(";", 1)[0].strip().lower()
        client_bytes = serializer.validated_data["bytes"]
        client_duration_ms = serializer.validated_data.get("durationMs")
        uploaded_duration_seconds = serializer.validated_data.get("uploadedDurationSeconds")
        recordings = session_doc.get("recordings") or []
        if any(
            item.get("publicId") == public_id and item.get("segmentIndex") == segment_index
            for item in recordings
            if isinstance(item, dict)
        ):
            return Response({"saved": True}, status=status.HTTP_200_OK)

        pending = session_doc.get("pendingRecording") or {}
        if pending.get("publicId") != public_id or pending.get("segmentIndex") != segment_index:
            return Response(
                {"message": "This recording upload was not prepared for the interview session."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        metadata = {}
        for attempt in range(5):
            try:
                metadata = get_media_metadata(public_id, "video", delivery_type="authenticated")
            except MediaValidationError as exc:
                return Response({"message": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
            except (CloudinaryConfigurationError, CloudinaryStorageError) as exc:
                logger.warning("Could not verify mock interview recording upload: %s", exc)
                return Response(
                    {"message": "The recording upload is not available yet. Please retry verification."},
                    status=status.HTTP_503_SERVICE_UNAVAILABLE,
                )
            has_duration = _positive_finite_duration_seconds(metadata.get("duration")) is not None
            has_size = isinstance(metadata.get("bytes"), int) and metadata["bytes"] > 0
            has_format = isinstance(metadata.get("format"), str) and bool(metadata["format"].strip())
            if has_duration and has_size and has_format:
                break
            if attempt < 4:
                time.sleep(0.25 * (2 ** attempt))

        duration = _positive_finite_duration_seconds(metadata.get("duration"))
        duration_source = "cloudinary-resource"
        invalid_fields = []
        duration_rejection_reason = None
        duration_delta_seconds = None
        duration_tolerance_seconds = None
        if duration is None and uploaded_duration_seconds is not None:
            duration = _positive_finite_duration_seconds(uploaded_duration_seconds)
            duration_source = "cloudinary-upload-response"
        elif (
            duration is not None
            and uploaded_duration_seconds is not None
            and abs(duration - uploaded_duration_seconds) > max(2, uploaded_duration_seconds * 0.01)
        ):
            invalid_fields.append("duration")
            duration_rejection_reason = "Cloudinary resource and upload duration values disagree."
        size = metadata.get("bytes")
        media_format = metadata.get("format")
        expected_format = {"video/webm": "webm", "video/mp4": "mp4"}.get(mime_type)
        if duration is None:
            invalid_fields.append("duration")
            duration_rejection_reason = (
                "Cloudinary resource and upload response durations are missing, non-numeric, "
                "non-finite, or not positive."
            )
        elif client_duration_ms is not None:
            duration_delta_seconds = duration - client_duration_ms / 1000
            duration_tolerance_seconds = max(2, client_duration_ms / 100_000)
            if abs(duration_delta_seconds) > duration_tolerance_seconds:
                invalid_fields.append("duration")
                duration_rejection_reason = "Cloudinary and client durations differ beyond tolerance."
        if not isinstance(size, int) or isinstance(size, bool) or size <= 0 or size > 2 * 1024 * 1024 * 1024:
            invalid_fields.append("bytes")
        elif size != client_bytes:
            invalid_fields.append("bytes")
        if not isinstance(media_format, str) or media_format.lower() not in {"webm", "mp4", "mov", "ogv"}:
            invalid_fields.append("format")
        if expected_format is None or (
            isinstance(media_format, str) and expected_format != media_format.lower()
        ):
            invalid_fields.append("mimeType")

        if invalid_fields:
            invalid_fields = list(dict.fromkeys(invalid_fields))
            logger.warning(
                "Mock interview recording metadata rejected: fields=%s format=%r bytes=%r "
                "client_duration_raw=%r client_duration_raw_type=%s client_duration_ms=%r "
                "cloudinary_duration_raw=%r cloudinary_duration_raw_type=%s "
                "cloudinary_duration_seconds=%r duration_delta_seconds=%r "
                "duration_tolerance_seconds=%r duration_source=%s "
                "uploaded_duration_seconds=%r duration_rejection_reason=%s",
                ",".join(invalid_fields),
                media_format,
                size,
                raw_duration_ms,
                type(raw_duration_ms).__name__,
                client_duration_ms,
                metadata.get("duration"),
                type(metadata.get("duration")).__name__,
                duration,
                duration_delta_seconds,
                duration_tolerance_seconds,
                duration_source,
                uploaded_duration_seconds,
                duration_rejection_reason or "A non-duration media field failed validation.",
            )
            try:
                cleanup = collection(MOCK_INTERVIEW_SESSIONS_COLLECTION).update_one(
                    {
                        "_id": session_doc["_id"],
                        "studentId": str(request.user.id),
                        "pendingRecording.publicId": public_id,
                        "pendingRecording.segmentIndex": segment_index,
                        "status": {"$ne": "completed"},
                    },
                    {
                        "$set": {
                            "pendingRecording": None,
                            "updatedAt": datetime.now(timezone.utc),
                        }
                    },
                )
            except PyMongoError:
                logger.exception("Could not reset invalid mock interview recording metadata.")
                return Response(
                    {
                        "message": "The recording metadata is invalid and could not be reset. Please retry.",
                        "invalidFields": invalid_fields,
                    },
                    status=status.HTTP_503_SERVICE_UNAVAILABLE,
                )
            if getattr(cleanup, "matched_count", 0):
                try:
                    delete_media(public_id, "video", delivery_type="authenticated")
                except (CloudinaryConfigurationError, CloudinaryStorageError, MediaValidationError):
                    logger.warning("Could not delete invalid mock interview recording asset.")
            return Response(
                {
                    "message": (
                        "The uploaded recording has invalid media metadata: "
                        f"{', '.join(invalid_fields)}. Retry the upload."
                    ),
                    "invalidFields": invalid_fields,
                    "retryUpload": bool(getattr(cleanup, "matched_count", 0)),
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        started_at = session_doc.get("startedAt")
        if not isinstance(started_at, datetime):
            return Response(
                {"message": "Interview recording timing information is unavailable."},
                status=status.HTTP_409_CONFLICT,
            )
        if started_at.tzinfo is None:
            started_at = started_at.replace(tzinfo=timezone.utc)
        configured_duration = int(session_doc.get("duration", 0)) * 60
        elapsed = (datetime.now(timezone.utc) - started_at).total_seconds()
        total_duration = sum(
            item.get("duration", 0)
            for item in recordings
            if isinstance(item, dict) and isinstance(item.get("duration"), (int, float))
        ) + duration
        if duration > configured_duration + 2 or total_duration > min(configured_duration, elapsed + 5) + 2:
            return Response(
                {"message": "The recording duration exceeds the server-authorized interview time."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        saved_recording = {
            "publicId": public_id,
            "segmentIndex": segment_index,
            "format": metadata["format"],
            "bytes": size,
            "duration": round(float(duration), 2),
            "uploadedAt": datetime.now(timezone.utc),
        }
        recordings.append(saved_recording)
        try:
            collection(MOCK_INTERVIEW_SESSIONS_COLLECTION).update_one(
                {
                    "_id": session_doc["_id"],
                    "studentId": str(request.user.id),
                    "status": {"$ne": "completed"},
                },
                {
                    "$set": {
                        "recordings": recordings,
                        "pendingRecording": None,
                        "updatedAt": saved_recording["uploadedAt"],
                    }
                },
            )
        except PyMongoError:
            logger.exception("Could not save verified mock interview recording metadata.")
            return Response(
                {"message": "The recording was uploaded but could not be linked to the interview. Please retry."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        return Response({"saved": True}, status=status.HTTP_200_OK)


class MockInterviewAnswerView(StudentAPIView):
    parser_classes = [JSONParser]

    def post(self, request, session_id):
        session_doc, error_response = _load_owned_session(request, session_id)
        if error_response is not None:
            return error_response
        if session_doc.get("status") == "completed":
            return Response(
                {"message": "Answers cannot be changed after the interview is completed."},
                status=status.HTTP_409_CONFLICT,
            )
        now = datetime.now(timezone.utc)
        expires_at = _session_expiration(session_doc)
        if expires_at is None:
            return Response(
                {"message": "The interview has not been started."},
                status=status.HTTP_409_CONFLICT,
            )
        if now >= expires_at:
            return Response(
                {"message": "Interview time is over. Your interview has ended.", "expired": True},
                status=status.HTTP_410_GONE,
            )

        serializer = MockInterviewAnswerSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        question_id = serializer.validated_data["questionId"]
        if not any(question.get("id") == question_id for question in session_doc.get("questions", [])):
            return Response(
                {"message": "Question does not belong to this interview session."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            result = collection(MOCK_INTERVIEW_SESSIONS_COLLECTION).update_one(
                {
                    "_id": session_doc["_id"],
                    "studentId": str(request.user.id),
                    "status": session_doc.get("status", "ready"),
                    "expiresAt": {"$gt": now},
                },
                {
                    "$set": {
                        f"draftAnswers.{question_id}": serializer.validated_data["answer"],
                        "status": "in_progress",
                        "updatedAt": now,
                    }
                },
            )
        except PyMongoError:
            logger.exception("Could not save mock interview answer.")
            return Response(
                {"message": "Your answer could not be saved right now. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        if result.matched_count == 0:
            return Response(
                {"message": "Answers cannot be changed after the interview is completed."},
                status=status.HTTP_409_CONFLICT,
            )
        return Response(
            {"questionId": question_id, "answer": serializer.validated_data["answer"], "saved": True},
            status=status.HTTP_200_OK,
        )


class MockInterviewSessionSubmitView(StudentAPIView):
    parser_classes = [JSONParser]

    def post(self, request, session_id):
        session_doc, error_response = _load_owned_session(request, session_id)
        if error_response is not None:
            return error_response

        if session_doc.get("status") == "completed" and isinstance(session_doc.get("evaluation"), dict):
            return Response(
                {
                    "message": "This mock interview has already been completed and evaluated.",
                    "alreadyCompleted": True,
                    "sessionId": str(session_doc["_id"]),
                    "results": _public_results_payload(session_doc),
                },
                status=status.HTTP_409_CONFLICT,
            )

        questions = session_doc.get("questions") or []
        question_ids = [item.get("id") for item in questions if isinstance(item, dict) and item.get("id")]
        now = datetime.now(timezone.utc)
        expires_at = _session_expiration(session_doc)
        if expires_at is None:
            return Response(
                {"message": "The interview has not been started."},
                status=status.HTTP_409_CONFLICT,
            )
        expired = now >= expires_at
        if session_doc.get("status") == "evaluating":
            evaluation_started_at = session_doc.get("evaluationStartedAt")
            if isinstance(evaluation_started_at, datetime):
                if evaluation_started_at.tzinfo is None:
                    evaluation_started_at = evaluation_started_at.replace(tzinfo=timezone.utc)
                if (now - evaluation_started_at).total_seconds() < 300:
                    return Response(
                        {"message": "Interview evaluation is already in progress. Please wait."},
                        status=status.HTTP_409_CONFLICT,
                    )
            try:
                collection(MOCK_INTERVIEW_SESSIONS_COLLECTION).update_one(
                    {
                        "_id": session_doc["_id"],
                        "studentId": str(request.user.id),
                        "status": "evaluating",
                    },
                    {"$set": {"status": "evaluation_failed", "updatedAt": now}},
                )
                session_doc, error_response = _load_owned_session(request, session_id)
            except PyMongoError:
                logger.exception("Could not recover a stalled mock interview evaluation.")
                return Response(
                    {"message": "Interview evaluation could not be resumed right now. Please try again."},
                    status=status.HTTP_503_SERVICE_UNAVAILABLE,
                )
            if error_response is not None:
                return error_response
        if not session_doc.get("recordings"):
            return Response(
                {"message": "The interview recording is not uploaded yet. Retry the upload before submitting."},
                status=status.HTTP_409_CONFLICT,
            )
        serializer = MockInterviewSubmissionSerializer(
            data=request.data,
            context={"question_ids": question_ids, "allow_empty": expired},
        )
        if not serializer.is_valid():
            first_error = "Please provide valid answers for your mock interview."
            for err_value in serializer.errors.values():
                if isinstance(err_value, list) and err_value:
                    first_error = str(err_value[0])
                    break
                if isinstance(err_value, str) and err_value.strip():
                    first_error = err_value.strip()
                    break
            return Response(
                {"message": first_error, "errors": serializer.errors},
                status=status.HTTP_400_BAD_REQUEST,
            )
        submitted_answers = serializer.validated_data["answers"]
        if expired:
            prior_submission_at = session_doc.get("answersSubmittedAt")
            if isinstance(prior_submission_at, datetime) and prior_submission_at.tzinfo is None:
                prior_submission_at = prior_submission_at.replace(tzinfo=timezone.utc)
            use_frozen_submission = bool(session_doc.get("answersFrozenAt")) or (
                isinstance(prior_submission_at, datetime) and prior_submission_at <= expires_at
            )
            saved_source = (
                session_doc.get("submittedAnswers")
                if use_frozen_submission
                else session_doc.get("draftAnswers")
            )
            saved_answers = _sanitize_submitted_answers_dict(saved_source)
            submitted_answers = {
                question_id: saved_answers.get(question_id, "")
                for question_id in question_ids
            }
        evaluation_language = serializer.validated_data.get("language") or session_doc.get("language", "en")

        sessions_collection = collection(MOCK_INTERVIEW_SESSIONS_COLLECTION)
        try:
            save_answers_result = sessions_collection.update_one(
                {
                    "_id": session_doc["_id"],
                    "studentId": str(request.user.id),
                    "status": session_doc.get("status", "ready"),
                },
                {
                    "$set": {
                        "submittedAnswers": submitted_answers,
                        "answersSubmittedAt": now,
                        **({"answersFrozenAt": now} if expired else {}),
                        "status": "evaluating",
                        "evaluationStartedAt": now,
                        "updatedAt": now,
                    }
                },
            )
        except PyMongoError:
            logger.exception("Could not save submitted mock interview answers.")
            return Response(
                {"message": "Could not save your interview answers right now. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        if getattr(save_answers_result, "matched_count", 0) == 0:
            latest_doc, latest_err = _load_owned_session(request, session_id)
            if latest_err is not None:
                return latest_err
            if latest_doc.get("status") == "completed" and isinstance(latest_doc.get("evaluation"), dict):
                return Response(
                    {
                        "message": "This mock interview has already been completed and evaluated.",
                        "alreadyCompleted": True,
                        "sessionId": str(latest_doc["_id"]),
                        "results": _public_results_payload(latest_doc),
                    },
                    status=status.HTTP_409_CONFLICT,
                )
            return Response(
                {"message": "Interview evaluation is already in progress. Please wait."},
                status=status.HTTP_409_CONFLICT,
            )

        if not settings.GEMINI_API_KEY:
            try:
                sessions_collection.update_one(
                    {
                        "_id": session_doc["_id"],
                        "studentId": str(request.user.id),
                        "status": "evaluating",
                    },
                    {"$set": {"status": "evaluation_failed", "updatedAt": datetime.now(timezone.utc)}},
                )
            except PyMongoError:
                logger.warning("Could not update evaluation_failed status on missing Gemini API key.")
            return Response(
                {"message": "AI mock interview evaluation is not configured. Set GEMINI_API_KEY on the server."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        try:
            response_text, model_used = _evaluate_interview_with_gemini(
                session_doc,
                submitted_answers,
                evaluation_language=evaluation_language,
            )
            evaluated_at = datetime.now(timezone.utc)
            evaluation = _validated_evaluation(response_text, session_doc, submitted_answers, evaluated_at)
        except Exception as exc:
            error_code = getattr(exc, "code", None)
            logger.warning(
                "Gemini mock interview evaluation failed (type=%s, code=%s).",
                type(exc).__name__,
                error_code if isinstance(error_code, int) else "unavailable",
            )
            try:
                sessions_collection.update_one(
                    {
                        "_id": session_doc["_id"],
                        "studentId": str(request.user.id),
                        "status": "evaluating",
                    },
                    {"$set": {"status": "evaluation_failed", "updatedAt": datetime.now(timezone.utc)}},
                )
            except PyMongoError:
                logger.warning("Could not record evaluation_failed status after Gemini error.")
            return _evaluation_error_response(exc)

        completed_updates = {
            "submittedAnswers": submitted_answers,
            "language": evaluation_language,
            "evaluation": evaluation,
            "evaluationModel": model_used,
            "status": "completed",
            "completedAt": evaluated_at,
            "updatedAt": evaluated_at,
        }
        try:
            complete_result = sessions_collection.update_one(
                {
                    "_id": session_doc["_id"],
                    "studentId": str(request.user.id),
                    "status": "evaluating",
                },
                {"$set": completed_updates},
            )
        except PyMongoError:
            logger.exception("Could not persist mock interview evaluation.")
            try:
                sessions_collection.update_one(
                    {
                        "_id": session_doc["_id"],
                        "studentId": str(request.user.id),
                        "status": "evaluating",
                    },
                    {"$set": {"status": "evaluation_failed", "updatedAt": datetime.now(timezone.utc)}},
                )
            except PyMongoError:
                logger.warning("Could not release the mock interview evaluation claim.")
            return Response(
                {"message": "Your answers are saved, but the evaluation results could not be saved. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        if getattr(complete_result, "matched_count", 0) == 0:
            latest_doc, latest_err = _load_owned_session(request, session_id)
            if latest_err is not None:
                return latest_err
            if latest_doc.get("status") == "completed" and isinstance(latest_doc.get("evaluation"), dict):
                return Response(
                    {
                        "message": "This mock interview has already been completed and evaluated.",
                        "alreadyCompleted": True,
                        "sessionId": str(latest_doc["_id"]),
                        "results": _public_results_payload(latest_doc),
                    },
                    status=status.HTTP_409_CONFLICT,
                )

        updated_doc = {**session_doc, **completed_updates}
        return Response(_public_results_payload(updated_doc), status=status.HTTP_200_OK)


class MockInterviewResultsView(StudentAPIView):
    def get(self, request, session_id):
        session_doc, error_response = _load_owned_session(request, session_id)
        if error_response is not None:
            return error_response

        if session_doc.get("status") != "completed" or not isinstance(session_doc.get("evaluation"), dict):
            return Response(
                {"message": "Mock interview results are not available yet because the interview has not been completed."},
                status=status.HTTP_409_CONFLICT,
            )

        return Response(_public_results_payload(session_doc), status=status.HTTP_200_OK)


class MockInterviewQuestionExplainSerializer(serializers.Serializer):
    language = serializers.ChoiceField(choices=LANGUAGES, required=False)


def _explain_question_with_gemini(session_doc, question_item, language):
    language_name = "French" if language == "fr" else "English"
    experience = session_doc.get("experience", "fresher")
    experience_text = _EXPERIENCE_DESCRIPTIONS.get(experience, experience)
    prompt = (
        "You are a helpful AI interviewer clarifying an interview question for a candidate during a voice interview.\n"
        f"Target job role: {session_doc.get('jobRole', '')}\n"
        f"Candidate experience level: {experience_text}\n"
        f"Difficulty: {question_item.get('difficulty', session_doc.get('difficulty', 'intermediate'))}\n"
        f"Focus area: {question_item.get('focusArea', '')}\n"
        f"Question: {question_item.get('question', '')}\n\n"
        "Instructions:\n"
        "- Briefly explain what the interviewer is looking for in plain, conversational language suitable to be read aloud.\n"
        "- Rephrase the core idea and highlight 1 or 2 dimensions the candidate can structure their answer around (such as trade-offs, steps, or a concrete example).\n"
        "- Do NOT give away a complete sample answer.\n"
        "- Keep the explanation concise (2 to 4 sentences, no markdown bullets or formatting characters).\n"
        f"- Write strictly in natural, professional {language_name}."
    )
    schema = {
        "type": "OBJECT",
        "properties": {
            "explanation": {"type": "STRING"},
        },
        "required": ["explanation"],
    }
    return _call_gemini_structured(
        prompt,
        schema,
        max_output_tokens=512,
        temperature=0.3,
        log_label="explanation",
    )


class MockInterviewQuestionExplainView(StudentAPIView):
    parser_classes = [JSONParser]

    def post(self, request, session_id, question_id):
        session_doc, error_response = _load_owned_session(request, session_id)
        if error_response is not None:
            return error_response

        question_item = next(
            (
                item
                for item in (session_doc.get("questions") or [])
                if isinstance(item, dict) and item.get("id") == question_id
            ),
            None,
        )
        if question_item is None:
            return Response(
                {"message": "Mock interview question not found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        serializer = MockInterviewQuestionExplainSerializer(data=request.data or {})
        serializer.is_valid(raise_exception=True)
        explanation_language = serializer.validated_data.get("language") or session_doc.get("language", "en")
        cache_key = f"{question_id}:{explanation_language}"
        existing_explanations = session_doc.get("questionExplanations")
        if isinstance(existing_explanations, dict):
            cached = existing_explanations.get(cache_key)
            if isinstance(cached, str) and cached.strip():
                return Response(
                    {
                        "sessionId": str(session_doc["_id"]),
                        "questionId": question_id,
                        "language": explanation_language,
                        "explanation": cached.strip(),
                        "cached": True,
                    },
                    status=status.HTTP_200_OK,
                )

        if not settings.GEMINI_API_KEY:
            return Response(
                {"message": "AI question explanation is not configured. Set GEMINI_API_KEY on the server."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        try:
            response_text, _model_used = _explain_question_with_gemini(
                session_doc,
                question_item,
                explanation_language,
            )
            payload = json.loads(response_text)
            explanation = _validate_non_empty_text(
                payload.get("explanation") if isinstance(payload, dict) else None,
                "explanation",
                max_length=1500,
            )
        except Exception as exc:
            error_code = getattr(exc, "code", None)
            logger.warning(
                "Gemini mock interview explanation failed (type=%s, code=%s).",
                type(exc).__name__,
                error_code if isinstance(error_code, int) else "unavailable",
            )
            if isinstance(exc, json.JSONDecodeError):
                return _evaluation_error_response(ValueError("Invalid explanation JSON."))
            return _evaluation_error_response(exc)

        updated_explanations = dict(existing_explanations) if isinstance(existing_explanations, dict) else {}
        updated_explanations[cache_key] = explanation
        try:
            collection(MOCK_INTERVIEW_SESSIONS_COLLECTION).update_one(
                {"_id": session_doc["_id"], "studentId": str(request.user.id)},
                {"$set": {"questionExplanations": updated_explanations, "updatedAt": datetime.now(timezone.utc)}},
            )
        except PyMongoError:
            logger.warning("Could not cache mock interview question explanation.")

        return Response(
            {
                "sessionId": str(session_doc["_id"]),
                "questionId": question_id,
                "language": explanation_language,
                "explanation": explanation,
                "cached": False,
            },
            status=status.HTTP_200_OK,
        )


class MockInterviewHistoryView(StudentAPIView):
    def get(self, request):
        try:
            sessions = collection(MOCK_INTERVIEW_SESSIONS_COLLECTION).find(
                {"studentId": str(request.user.id)}
            ).sort("createdAt", -1).limit(100)
            interviews = [
                {
                    "sessionId": str(session["_id"]),
                    "jobRole": session.get("jobRole", ""),
                    "interviewType": session.get("interviewType", ""),
                    "createdAt": _format_iso_timestamp(session.get("createdAt")),
                    "durationSeconds": _session_duration_seconds(session),
                    "status": session.get("status", "ready"),
                    "overallScore": (session.get("evaluation") or {}).get("overallScore"),
                    "questionCount": session.get("questionCount", 0),
                }
                for session in sessions
            ]
        except PyMongoError:
            logger.exception("Could not load mock interview history.")
            return Response(
                {"message": "Could not load your interview history right now."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        return Response({"interviews": interviews}, status=status.HTTP_200_OK)

def _recording_uuid(value):
    try:
        return str(uuid.UUID(str(value)))
    except (TypeError, ValueError, AttributeError):
        return None


def _session_object_id(value):
    try:
        return ObjectId(str(value))
    except (InvalidId, TypeError):
        return None


def _recorded_at_value(value):
    if not isinstance(value, datetime):
        return ""
    normalized = value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)
    return normalized.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def _recording_payload(document, *, include_thumbnail=False):
    duration_ms = document.get("durationMs", 0)
    try:
        duration_ms = max(0, int(duration_ms))
    except (TypeError, ValueError):
        duration_ms = 0

    payload = {
        "recordingId": str(document.get("recordingId") or document.get("_id") or ""),
        "sessionId": str(document.get("sessionId") or ""),
        "interviewRole": str(document.get("interviewRole") or "Mock Interview"),
        "recordingDateTime": _recorded_at_value(document.get("recordedAt")),
        "durationMs": duration_ms,
        "durationSeconds": round(duration_ms / 1000),
        "uploadStatus": str(document.get("uploadStatus") or "failed"),
        "uploadError": str(document.get("uploadError") or ""),
    }

    if (
        include_thumbnail
        and payload["uploadStatus"] == "complete"
        and document.get("publicId")
    ):
        payload["thumbnailUrl"] = create_signed_video_delivery_url(
            document["publicId"],
            document.get("format"),
            document.get("version"),
            thumbnail=True,
        )
    else:
        payload["thumbnailUrl"] = ""

    return payload


def _owned_recording(request, recording_id):
    normalized_id = _recording_uuid(recording_id)
    if normalized_id is None:
        return None, Response(
            {"message": "Interview recording not found."},
            status=status.HTTP_404_NOT_FOUND,
        )

    try:
        document = collection(MOCK_INTERVIEW_RECORDINGS_COLLECTION).find_one(
            {"_id": normalized_id, "studentId": str(request.user.id)}
        )
    except PyMongoError:
        logger.exception("Could not load an owned mock interview recording.")
        return None, Response(
            {"message": "Interview recording data could not be loaded. Please try again."},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )

    if document is None:
        return None, Response(
            {"message": "Interview recording not found."},
            status=status.HTTP_404_NOT_FOUND,
        )
    return document, None


class MockInterviewRecordingsView(StudentAPIView):
    parser_classes = [MultiPartParser, FormParser]

    def get(self, request):
        try:
            documents = list(collection(MOCK_INTERVIEW_RECORDINGS_COLLECTION).find(
                {"studentId": str(request.user.id)}
            ).sort("recordedAt", -1).limit(MAX_RECORDINGS_PER_STUDENT))
        except (PyMongoError, RuntimeError):
            logger.exception("Could not load mock interview recordings.")
            return Response(
                {"message": "Interview recordings could not be loaded. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        recordings = []
        for document in documents:
            recording = _recording_payload(document)
            if recording["uploadStatus"] == "complete" and document.get("publicId"):
                try:
                    recording["thumbnailUrl"] = create_signed_video_delivery_url(
                        document["publicId"],
                        document.get("format"),
                        document.get("version"),
                        thumbnail=True,
                    )
                except (
                    CloudinaryConfigurationError,
                    CloudinaryStorageError,
                    MediaValidationError,
                ) as thumbnail_error:
                    logger.warning(
                        "Could not create thumbnail for mock interview recording %s (error_type=%s).",
                        recording["recordingId"],
                        type(thumbnail_error).__name__,
                    )
            recordings.append(recording)
        return Response({"recordings": recordings}, status=status.HTTP_200_OK)

    def post(self, request):
        recording_id = _recording_uuid(request.data.get("recordingId"))
        session_object_id = _session_object_id(request.data.get("sessionId"))
        uploaded_file = request.FILES.get("recording")
        try:
            duration_ms = int(request.data.get("durationMs"))
        except (TypeError, ValueError):
            duration_ms = -1

        if recording_id is None:
            return Response(
                {"message": "A valid recording ID is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if session_object_id is None:
            return Response(
                {"message": "A valid interview session ID is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if uploaded_file is None:
            return Response(
                {"message": "The completed recording file is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if not 0 <= duration_ms <= MAX_RECORDING_DURATION_MS:
            return Response(
                {"message": "The recording duration is invalid."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        user_id = str(request.user.id)
        try:
            session_document = collection(MOCK_INTERVIEW_SESSIONS_COLLECTION).find_one(
                {"_id": session_object_id, "studentId": user_id}
            )
            recordings = collection(MOCK_INTERVIEW_RECORDINGS_COLLECTION)
            existing = recordings.find_one({"_id": recording_id})
        except PyMongoError:
            logger.exception("Could not validate a mock interview recording upload.")
            return Response(
                {"message": "Recording data could not be saved. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        if session_document is None:
            return Response(
                {"message": "Mock interview session not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        if existing is not None:
            if existing.get("studentId") != user_id:
                return Response(
                    {"message": "Interview recording not found."},
                    status=status.HTTP_404_NOT_FOUND,
                )
            if str(existing.get("sessionId")) != str(session_object_id):
                return Response(
                    {"message": "This recording ID is already linked to another interview."},
                    status=status.HTTP_409_CONFLICT,
                )
            if existing.get("uploadStatus") == "complete":
                return Response(
                    _recording_payload(existing),
                    status=status.HTTP_200_OK,
                )

        now = datetime.now(timezone.utc)
        interview_role = str(session_document.get("jobRole") or "Mock Interview")[:120]
        if existing is None:
            document = {
                "_id": recording_id,
                "recordingId": recording_id,
                "studentId": user_id,
                "sessionId": str(session_object_id),
                "interviewRole": interview_role,
                "recordedAt": now,
                "durationMs": duration_ms,
                "uploadStatus": "uploading",
                "uploadError": "",
                "createdAt": now,
                "updatedAt": now,
            }
            try:
                recordings.insert_one(document)
            except DuplicateKeyError:
                try:
                    existing = recordings.find_one({"_id": recording_id})
                except PyMongoError:
                    logger.exception("Could not reload a concurrent mock interview upload.")
                    return Response(
                        {"message": "Recording data could not be saved. Please try again."},
                        status=status.HTTP_503_SERVICE_UNAVAILABLE,
                    )
                if existing is None or existing.get("studentId") != user_id:
                    return Response(
                        {"message": "Interview recording not found."},
                        status=status.HTTP_404_NOT_FOUND,
                    )
                if str(existing.get("sessionId")) != str(session_object_id):
                    return Response(
                        {"message": "This recording ID is already linked to another interview."},
                        status=status.HTTP_409_CONFLICT,
                    )
            except PyMongoError:
                logger.exception("Could not create mock interview recording metadata.")
                return Response(
                    {"message": "Recording data could not be saved. Please try again."},
                    status=status.HTTP_503_SERVICE_UNAVAILABLE,
                )
        else:
            try:
                recordings.update_one(
                    {"_id": recording_id, "studentId": user_id},
                    {"$set": {
                        "durationMs": duration_ms,
                        "uploadStatus": "uploading",
                        "uploadError": "",
                        "updatedAt": now,
                    }},
                )
            except PyMongoError:
                logger.exception("Could not retry mock interview recording metadata.")
                return Response(
                    {"message": "Recording data could not be saved. Please try again."},
                    status=status.HTTP_503_SERVICE_UNAVAILABLE,
                )

        idempotency_key = hashlib.sha256(recording_id.encode("utf-8")).hexdigest()
        try:
            media = upload_media(
                uploaded_file,
                "mock_interview_recording",
                owner_id=user_id,
                idempotency_key=idempotency_key,
            )
        except MediaValidationError as exc:
            self._mark_upload_failed(recordings, recording_id, user_id, "invalid_media")
            return Response(
                {
                    "message": str(exc),
                    "recordingId": recording_id,
                    "uploadStatus": "failed",
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        except (CloudinaryConfigurationError, CloudinaryStorageError):
            logger.exception("Cloudinary could not store a mock interview recording.")
            self._mark_upload_failed(recordings, recording_id, user_id, "cloudinary_unavailable")
            return Response(
                {
                    "message": "The recording could not be uploaded. Retry when your connection is available.",
                    "recordingId": recording_id,
                    "uploadStatus": "failed",
                },
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        completed_at = datetime.now(timezone.utc)
        try:
            result = recordings.update_one(
                {"_id": recording_id, "studentId": user_id},
                {"$set": {
                    "cloudinaryUrl": media["secureUrl"],
                    "publicId": media["publicId"],
                    "resourceType": media["resourceType"],
                    "format": media["format"],
                    "bytes": media["bytes"],
                    "cloudinaryDuration": media.get("duration"),
                    "version": media.get("version"),
                    "uploadStatus": "complete",
                    "uploadError": "",
                    "updatedAt": completed_at,
                }},
            )
            if result.matched_count != 1:
                raise PyMongoError("Recording metadata disappeared during upload.")
        except PyMongoError:
            logger.exception("Could not finalize mock interview recording metadata.")
            try:
                delete_media(media["publicId"], "video")
            except (CloudinaryConfigurationError, CloudinaryStorageError, MediaValidationError):
                logger.exception("Could not clean up an unlinked mock interview recording.")
            self._mark_upload_failed(recordings, recording_id, user_id, "metadata_save_failed")
            return Response(
                {
                    "message": "The recording uploaded, but its metadata could not be saved. Retry the upload.",
                    "recordingId": recording_id,
                    "uploadStatus": "failed",
                },
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        try:
            completed_record = recordings.find_one(
                {"_id": recording_id, "studentId": user_id}
            )
        except PyMongoError:
            logger.exception("Could not reload completed mock interview recording metadata.")
            return Response(
                {
                    "message": "The recording was uploaded, but its details could not be reloaded.",
                    "recordingId": recording_id,
                    "uploadStatus": "complete",
                },
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        return Response(
            _recording_payload(completed_record or {
                "_id": recording_id,
                "sessionId": str(session_object_id),
                "interviewRole": interview_role,
                "recordedAt": now,
                "durationMs": duration_ms,
                "uploadStatus": "complete",
            }),
            status=status.HTTP_201_CREATED if existing is None else status.HTTP_200_OK,
        )

    @staticmethod
    def _mark_upload_failed(recordings, recording_id, user_id, reason):
        try:
            recordings.update_one(
                {"_id": recording_id, "studentId": user_id},
                {"$set": {
                    "uploadStatus": "failed",
                    "uploadError": reason,
                    "updatedAt": datetime.now(timezone.utc),
                }},
            )
        except PyMongoError:
            logger.exception("Could not mark a failed mock interview upload.")


class MockInterviewRecordingFileView(StudentAPIView):
    def get(self, request, recording_id):
        document, error_response = _owned_recording(request, recording_id)
        if error_response is not None:
            return error_response
        if document.get("uploadStatus") != "complete":
            return Response(
                {"message": "This interview recording is not available yet."},
                status=status.HTTP_409_CONFLICT,
            )

        try:
            url = create_signed_video_delivery_url(
                document.get("publicId"),
                document.get("format"),
                document.get("version"),
                attachment=request.query_params.get("download") == "true",
            )
        except CloudinaryConfigurationError:
            logger.error("Cloudinary is not configured for mock interview recording delivery.")
            return Response(
                {"message": "Recording playback is temporarily unavailable."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        except (CloudinaryStorageError, MediaValidationError):
            logger.exception("Could not create a secure mock interview recording URL.")
            return Response(
                {"message": "Recording playback is temporarily unavailable."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        return Response({"url": url}, status=status.HTTP_200_OK)


class MockInterviewRecordingDeleteView(StudentAPIView):
    def delete(self, request, recording_id):
        document, error_response = _owned_recording(request, recording_id)
        if error_response is not None:
            return error_response

        public_id = document.get("publicId")
        if public_id:
            try:
                delete_media(public_id, "video")
            except (CloudinaryConfigurationError, CloudinaryStorageError, MediaValidationError):
                logger.exception("Could not delete a mock interview recording from Cloudinary.")
                return Response(
                    {"message": "The recording could not be deleted from storage. Please retry."},
                    status=status.HTTP_503_SERVICE_UNAVAILABLE,
                )

        try:
            result = collection(MOCK_INTERVIEW_RECORDINGS_COLLECTION).delete_one(
                {"_id": document["_id"], "studentId": str(request.user.id)}
            )
        except PyMongoError:
            logger.exception("Could not delete mock interview recording metadata.")
            return Response(
                {"message": "The recording was removed from storage, but its metadata could not be deleted."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        if result.deleted_count != 1:
            return Response(
                {"message": "Interview recording not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        return Response(status=status.HTTP_204_NO_CONTENT)
