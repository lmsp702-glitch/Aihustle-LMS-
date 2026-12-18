import copy
import io
import logging
import math
import re
import secrets
import urllib.error
import urllib.request
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from urllib.parse import urlparse

from bson import ObjectId
from bson.errors import InvalidId
from cloudinary.utils import private_download_url
from drf_spectacular.utils import extend_schema
from django.conf import settings
from django.http import FileResponse, HttpResponse, HttpResponseRedirect
from gridfs import GridFSBucket
from gridfs.errors import NoFile
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError
from pymongo.errors import PyMongoError
from rest_framework import status
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from authentication.approval import hustler_access_error, is_hustler_account
from authentication.email_notifications import (
    EmailNotificationDeliveryError,
    send_course_completed_email,
)
from authentication.services import EmailVerificationConfigurationError
from core.assignment_attempts import (
    ASSIGNMENT_DEADLINE_DAYS,
    AssignmentPolicyError,
    assignment_policy_status,
    enrollment_started_at,
    get_assignment_policy,
)
from core.course_progress import (
    assignment_submission_is_passed,
    calculate_course_progress,
)
from core.course_access import (
    is_published_course,
    public_preview_course,
    remove_legacy_course_audio_fields,
)
from core.quiz_duration import (
    normalize_course_quiz_durations,
    normalize_quiz_duration_minutes,
)
from core.cloudinary_storage import (
    CloudinaryConfigurationError,
    CloudinaryStorageError,
    MediaValidationError,
    configure_cloudinary,
    delete_media,
    is_cloudinary_delivery_url,
    upload_media,
)
from core.mongo import serialize_document
from core.mongodb import collection, get_database
from core.student_notifications import create_student_notification
from student_api.certificate_generation import (
    CertificateRenderError,
    issue_course_completion_certificate,
    render_certificate_pdf,
)


logger = logging.getLogger(__name__)

REFERRAL_CODE_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
REFERRAL_CODE_LENGTH = 6
REFERRAL_CODE_EXPIRY_DAYS = 15
REFERRAL_CODE_DAILY_LIMIT = 5
REFERRAL_CODE_TOTAL_LIMIT = 20
REFERRAL_CODE_GENERATION_ATTEMPTS = 10


def _id_value(value):
    if isinstance(value, ObjectId):
        return str(value)
    if isinstance(value, dict):
        return {key: _id_value(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_id_value(item) for item in value]
    return value


def _document(document):
    if document is None:
        return None
    result = _id_value(dict(document))
    if "_id" in result:
        result.setdefault("id", result["_id"])
    return result


def _remove_quiz_answers(value):
    sensitive_keys = {
        "correctOptionIndices",
        "correctOptionIndex",
        "correctAnswer",
        "correctAnswerIndex",
        "correctAnswers",
        "answerKey",
    }
    if isinstance(value, dict):
        return {
            key: _remove_quiz_answers(item)
            for key, item in value.items()
            if key not in sensitive_keys
        }
    if isinstance(value, list):
        return [_remove_quiz_answers(item) for item in value]
    return value


def _object_id(value):
    try:
        return ObjectId(str(value))
    except (InvalidId, TypeError):
        return None


def _user_query(user):
    if isinstance(user, dict):
        user_id = user.get("_id") or user.get("id")
    else:
        user_id = getattr(user, "id", user)
    values = [user_id]
    object_id = _object_id(user_id)
    if object_id is not None:
        values.append(object_id)
    return {
        "$or": [
            {field: value}
            for field in ("studentId", "student_id", "userId", "user_id")
            for value in values
        ]
    }


def _admin_notification_query(user):
    user_id = getattr(user, "id", user)
    values = [str(user_id)]
    object_id = _object_id(user_id)
    if object_id is not None:
        values.append(object_id)
    recipient_fields = ("recipientId", "adminId", "admin_id", "userId", "user_id")
    return _combine(
        {
            "$or": [
                {"recipientRole": "main_admin"},
                {"recipientRole": {"$exists": False}},
            ]
        },
        {
            "$or": [
                {field: value}
                for field in recipient_fields
                for value in values
            ]
        },
        {"deletedAt": None},
    )


def _combine(*queries):
    return {"$and": list(queries)}


def _course_query(course_id):
    values = [str(course_id)]
    object_id = _object_id(course_id)
    if object_id is not None:
        values.append(object_id)
    return {
        "$or": [
            {field: value}
            for field in ("courseId", "course_id")
            for value in values
        ]
    }


def _course_document(course_id, projection=None):
    object_id = _object_id(course_id)
    candidates = []
    if object_id is not None:
        candidates.append({"_id": object_id})
    candidates.append({"_id": str(course_id)})
    for query in candidates:
        course = collection("courses").find_one(query, projection) if projection is not None else collection("courses").find_one(query)
        if course is not None:
            return course
    return None


def _is_published(course, user=None):
    return is_published_course(course, user)


def _public_course(course):
    result = _remove_quiz_answers(_document(course))
    if result is None:
        return None
    normalize_course_quiz_durations(result)
    remove_legacy_course_audio_fields(result)
    result.pop("contentUpdateHistory", None)
    course_quizzes = result.get("quizzes")
    if isinstance(course_quizzes, list):
        result["quizzes"] = [
            quiz for quiz in course_quizzes
            if isinstance(quiz, dict) and quiz.get("_id")
        ]
    for module in result.get("modules", []) or []:
        if not isinstance(module, dict):
            continue
        module_quiz = module.get("quiz")
        if isinstance(module_quiz, dict) and not module_quiz.get("_id"):
            module.pop("quiz", None)
        content_items = module.get("contentItems")
        if isinstance(content_items, list):
            module["contentItems"] = [
                item for item in content_items
                if not isinstance(item, dict)
                or item.get("type") != "quiz"
                or (
                    (item.get("quiz") if isinstance(item.get("quiz"), dict) else item)
                    .get("_id")
                )
            ]
    result.setdefault("title", result.get("name", "Course"))
    result.setdefault("name", result["title"])
    return result


def _course_lessons(course):
    lessons = []
    seen = set()
    for module in course.get("modules", []) or []:
        if not isinstance(module, dict):
            continue
        candidates = []
        candidates.extend(module.get("lessons", []) or [])
        candidates.extend(module.get("videoLessons", []) or [])
        for item in module.get("contentItems", []) or []:
            if not isinstance(item, dict):
                continue
            if str(item.get("type", "")).lower() in {"video-lesson", "video_lesson", "lesson"}:
                candidates.append(item.get("lesson") or item)
        for lesson in candidates:
            if not isinstance(lesson, dict):
                continue
            key = str(lesson.get("_id") or id(lesson))
            if key not in seen:
                seen.add(key)
                lessons.append(lesson)
    return lessons


def _ensure_course_assignment_ids(course, retries=1):
    course_id = course.get("_id")
    if course_id is None:
        raise RuntimeError("The course does not have a saved MongoDB ID.")

    fields = {}
    seen = set()

    def assign_id(assignment):
        if not isinstance(assignment, dict):
            return
        assignment_id = assignment.get("_id") or assignment.get("id")
        key = str(assignment_id) if assignment_id is not None else ""
        if not key or key in seen:
            assignment_id = ObjectId()
            key = str(assignment_id)
        if assignment.get("_id") != assignment_id:
            assignment["_id"] = assignment_id
        seen.add(key)

    assignments = copy.deepcopy(course.get("assignments", []))
    if isinstance(assignments, list):
        for assignment in assignments:
            assign_id(assignment)
        if assignments != course.get("assignments", []):
            fields["assignments"] = assignments

    modules = copy.deepcopy(course.get("modules", []))
    if isinstance(modules, list):
        for module in modules:
            if not isinstance(module, dict):
                continue
            for assignment in module.get("assignments", []) or []:
                assign_id(assignment)
            for item in module.get("contentItems", []) or []:
                if isinstance(item, dict) and str(item.get("type", "")).lower() == "assignment":
                    assign_id(item)
        if modules != course.get("modules", []):
            fields["modules"] = modules

    if not fields:
        return course

    query = {"_id": course_id}
    for field in fields:
        query[field] = course[field] if field in course else {"$exists": False}
    updated = collection("courses").find_one_and_update(
        query,
        {"$set": fields},
        return_document=ReturnDocument.AFTER,
    )
    if updated is not None:
        return updated
    if retries <= 0:
        raise RuntimeError("Could not save assignment IDs to the course.")
    latest = collection("courses").find_one({"_id": course_id})
    if latest is None:
        raise RuntimeError("The course disappeared while assignment IDs were being saved.")
    return _ensure_course_assignment_ids(latest, retries - 1)


def _course_assignments(course_id, course=None, projection=None):
    assignments = []
    if course:
        embedded = course.get("assignments", [])
        if isinstance(embedded, list):
            assignments.extend(item for item in embedded if isinstance(item, dict))
        for module in course.get("modules", []) or []:
            if not isinstance(module, dict):
                continue
            assignments.extend(
                item for item in module.get("assignments", []) or []
                if isinstance(item, dict)
            )
            for content_item in module.get("contentItems", []) or []:
                if not isinstance(content_item, dict):
                    continue
                if str(content_item.get("type", "")).lower() != "assignment":
                    continue
                assignment = content_item.get("assignment")
                assignments.append(
                    {**assignment, **content_item}
                    if isinstance(assignment, dict)
                    else content_item
                )
    query = _course_query(course_id)
    cursor = collection("assignments").find(query, projection) if projection is not None else collection(
        "assignments"
    ).find(query)
    assignments.extend(list(cursor.limit(200)))
    unique = {}
    for assignment in assignments:
        key = str(assignment.get("_id") or assignment.get("id") or assignment.get("title"))
        unique[key] = assignment
    return list(unique.values())


def _course_quizzes(course):
    quizzes = []
    quizzes.extend(item for item in course.get("quizzes", []) or [] if isinstance(item, dict))
    for module in course.get("modules", []) or []:
        if not isinstance(module, dict):
            continue
        if isinstance(module.get("quiz"), dict):
            quizzes.append(module["quiz"])
        for item in module.get("contentItems", []) or []:
            if isinstance(item, dict) and item.get("type") == "quiz":
                quizzes.append(item.get("quiz") or item)
    unique = {}
    for quiz in quizzes:
        key = str(quiz.get("_id") or quiz.get("id") or quiz.get("title"))
        unique[key] = quiz
    return list(unique.values())


def _student_results_course(course, assignments, assignment_states):
    course_quizzes = []
    seen_quiz_ids = set()
    for quiz in _course_quizzes(course):
        quiz = quiz.get("quiz") if isinstance(quiz.get("quiz"), dict) else quiz
        quiz_id = quiz.get("_id") or quiz.get("id")
        if not quiz_id or str(quiz_id) in seen_quiz_ids:
            continue
        seen_quiz_ids.add(str(quiz_id))
        course_quizzes.append({
            "_id": _id_value(quiz_id),
            "title": quiz.get("title") or "Quiz",
        })

    course_assignments = []
    for assignment in assignments:
        assignment_id = assignment.get("_id") or assignment.get("id")
        if not assignment_id:
            continue
        item = {
            "_id": _id_value(assignment_id),
            "title": assignment.get("title") or "Assignment",
        }
        for field in ("points", "maximumMarks"):
            if field in assignment:
                item[field] = assignment[field]
        attempt_state = assignment_states.get(str(assignment_id))
        if attempt_state is not None:
            item["attemptState"] = attempt_state
        course_assignments.append(item)

    modules = []
    for module in course.get("modules", []) or []:
        if not isinstance(module, dict):
            continue
        result_module = {
            field: _id_value(module[field])
            for field in ("_id", "title", "order")
            if field in module
        }
        video_items = [
            item for item in module.get("contentItems", []) or []
            if isinstance(item, dict) and item.get("type") == "video-lesson"
        ]
        if video_items:
            result_module["contentItems"] = [
                {
                    field: _id_value(item[field])
                    for field in ("type", "_id", "title", "order")
                    if field in item
                }
                for item in video_items
            ]
        else:
            lessons = module.get("lessons", [])
            if isinstance(lessons, dict):
                lessons = lessons.get("lessons") or lessons.get("items") or list(lessons.values())
            if isinstance(lessons, list):
                result_module["lessons"] = [
                    {
                        field: _id_value(lesson[field])
                        for field in ("_id", "id", "title", "order")
                        if field in lesson
                    }
                    for lesson in lessons
                    if isinstance(lesson, dict)
                ]
        modules.append(result_module)
    return {
        "_id": _id_value(course.get("_id")),
        "title": course.get("title") or course.get("name") or "Course",
        "name": course.get("name") or course.get("title") or "Course",
        "thumbnailUrl": course.get("thumbnailUrl") or course.get("thumbnail_url") or "",
        "modules": modules,
        "quizzes": course_quizzes,
        "assignments": course_assignments,
    }


def _course_activity_definitions(course_id, course, assignments=None):
    course_assignments = assignments
    if course_assignments is None and course_id:
        course_assignments = _course_assignments(course_id, course)
    activities = []
    for activity_type, items in (
        ("video-lesson", _course_lessons(course or {})),
        ("quiz", _course_quizzes(course or {})),
        ("assignment", course_assignments or []),
    ):
        for item in items:
            if activity_type == "quiz" and isinstance(item.get("quiz"), dict):
                item = item["quiz"]
            activity_id = item.get("_id") or item.get("id")
            if activity_id is not None:
                activities.append({"type": activity_type, "id": str(activity_id)})
    return activities


def _quiz_attempts_for(user, course_id, quiz_id):
    query = _combine(
        _user_query(user),
        _course_query(course_id),
        {"$or": [{"quizId": str(quiz_id)}, {"quiz_id": str(quiz_id)}]},
    )
    return list(
        collection("quiz_attempts").find(query).sort("createdAt", -1).limit(100)
    )


QUIZ_MAX_COMPLETED_ATTEMPTS = 3
QUIZ_ATTEMPT_LOCK_DURATION = timedelta(hours=24)


def _quiz_policy_key(user, course_id, quiz_id):
    return f"{user.id}:{course_id}:{quiz_id}"


def _record_completed_quiz_attempt(
    user,
    course_id,
    quiz_id,
    attempt,
    now,
    max_attempts=QUIZ_MAX_COMPLETED_ATTEMPTS,
):
    policy_id = _quiz_policy_key(user, course_id, quiz_id)
    attempt_id = str(attempt["_id"])
    policies = collection("quiz_attempt_policies")

    for _ in range(3):
        policy = policies.find_one({"_id": policy_id})
        if policy is None:
            raise RuntimeError("The quiz attempt policy is missing.")
        completed_ids = {str(value) for value in policy.get("completedAttemptIds", [])}
        if attempt_id in completed_ids:
            return policy
        completed_count = int(policy.get("completedAttempts", 0) or 0)
        if completed_count >= max_attempts:
            raise RuntimeError("The quiz attempt limit was reached before this attempt completed.")

        updated_fields = {
            "updatedAt": now,
        }
        if policy.get("activeAttemptId") in (None, attempt_id):
            updated_fields["activeAttemptId"] = None
        if completed_count + 1 == max_attempts:
            updated_fields["lockedUntil"] = now + QUIZ_ATTEMPT_LOCK_DURATION
        updated = policies.find_one_and_update(
            {
                "_id": policy_id,
                "completedAttempts": completed_count,
                "completedAttemptIds": {"$ne": attempt_id},
            },
            {
                "$addToSet": {"completedAttemptIds": attempt_id},
                "$inc": {"completedAttempts": 1},
                "$set": updated_fields,
            },
            return_document=ReturnDocument.AFTER,
        )
        if updated is not None:
            return updated

    raise RuntimeError("The quiz attempt count could not be updated.")


def _quiz_attempt_policy(
    user,
    course_id,
    quiz_id,
    attempts=None,
    now=None,
    max_attempts=QUIZ_MAX_COMPLETED_ATTEMPTS,
):
    now = now or datetime.now(timezone.utc)
    attempts = _quiz_attempts_for(user, course_id, quiz_id) if attempts is None else attempts
    policy_id = _quiz_policy_key(user, course_id, quiz_id)
    policies = collection("quiz_attempt_policies")
    policy = policies.find_one({"_id": policy_id})
    if policy is None:
        completed = sorted(
            (item for item in attempts if item.get("status") == "submitted"),
            key=lambda item: _coerce_datetime(item.get("submittedAt") or item.get("createdAt")),
        )
        completed = completed[:max_attempts]
        completed_ids = [str(item["_id"]) for item in completed if item.get("_id") is not None]
        locked_until = None
        legacy_locks = [
            _coerce_datetime(item["lockedUntil"])
            for item in attempts
            if item.get("lockedUntil") and _coerce_datetime(item["lockedUntil"]) > now
        ]
        if legacy_locks:
            locked_until = max(legacy_locks)
            completed_ids = [str(item["_id"]) for item in completed[-max_attempts:] if item.get("_id") is not None]
        elif len(completed) == max_attempts:
            third_submission = _coerce_datetime(
                completed[-1].get("submittedAt") or completed[-1].get("createdAt")
            )
            legacy_lock_until = third_submission + QUIZ_ATTEMPT_LOCK_DURATION
            if legacy_lock_until > now:
                locked_until = legacy_lock_until
            else:
                completed_ids = []
                completed = []
        active = next((item for item in attempts if item.get("status") == "started"), None)
        cycle_id = str(ObjectId())
        initial_policy = {
            "_id": policy_id,
            "studentId": user.id,
            "courseId": str(course_id),
            "quizId": str(quiz_id),
            "cycleId": cycle_id,
            "completedAttempts": (
                max_attempts
                if locked_until and _coerce_datetime(locked_until) > now
                else len(completed_ids)
            ),
            "completedAttemptIds": completed_ids,
            "lockedUntil": locked_until,
            "activeAttemptId": str(active["_id"]) if active and active.get("_id") else None,
            "createdAt": now,
            "updatedAt": now,
        }
        try:
            policy = policies.find_one_and_update(
                {"_id": policy_id},
                {"$setOnInsert": initial_policy},
                upsert=True,
                return_document=ReturnDocument.AFTER,
            )
        except DuplicateKeyError:
            policy = policies.find_one({"_id": policy_id})
        if policy is None:
            raise RuntimeError("The quiz attempt policy could not be initialized.")

    locked_until = policy.get("lockedUntil")
    if locked_until and _coerce_datetime(locked_until) <= now:
        policy = policies.find_one_and_update(
            {"_id": policy_id, "lockedUntil": locked_until},
            {"$set": {
                "cycleId": str(ObjectId()),
                "completedAttempts": 0,
                "completedAttemptIds": [],
                "lockedUntil": None,
                "activeAttemptId": None,
                "cycleStartedAt": now,
                "updatedAt": now,
            }},
            return_document=ReturnDocument.AFTER,
        ) or policies.find_one({"_id": policy_id})
        if policy is None:
            raise RuntimeError("The quiz attempt policy could not be refreshed.")

    cycle_id = policy.get("cycleId")
    completed_ids = {str(value) for value in policy.get("completedAttemptIds", [])}
    for attempt in attempts:
        if (
            attempt.get("status") == "submitted"
            and attempt.get("policyCycleId") == cycle_id
            and attempt.get("_id") is not None
            and str(attempt["_id"]) not in completed_ids
        ):
            policy = _record_completed_quiz_attempt(
                user,
                course_id,
                quiz_id,
                attempt,
                _coerce_datetime(attempt.get("submittedAt") or now),
                max_attempts=max_attempts,
            )
            completed_ids = {str(value) for value in policy.get("completedAttemptIds", [])}

    active = next((item for item in attempts if item.get("status") == "started"), None)
    if active is not None and active.get("_id") is not None:
        active_id = str(active["_id"])
        if active.get("policyCycleId") != cycle_id:
            updated_attempt = collection("quiz_attempts").find_one_and_update(
                {"_id": active["_id"], "status": "started"},
                {"$set": {"policyCycleId": cycle_id}},
                return_document=ReturnDocument.AFTER,
            )
            if updated_attempt is None:
                raise RuntimeError("The active quiz attempt could not be linked to its policy cycle.")
        if policy.get("activeAttemptId") != active_id:
            policy = policies.find_one_and_update(
                {"_id": policy_id, "activeAttemptId": policy.get("activeAttemptId")},
                {"$set": {"activeAttemptId": active_id, "updatedAt": now}},
                return_document=ReturnDocument.AFTER,
            )
            if policy is None:
                policy = policies.find_one({"_id": policy_id})
                if policy is None or policy.get("activeAttemptId") != active_id:
                    raise RuntimeError("The active quiz attempt could not be linked to its policy.")
    elif policy.get("activeAttemptId"):
        cleared_policy = policies.find_one_and_update(
            {"_id": policy_id, "activeAttemptId": policy["activeAttemptId"]},
            {"$set": {"activeAttemptId": None, "updatedAt": now}},
            return_document=ReturnDocument.AFTER,
        )
        policy = cleared_policy or policies.find_one({"_id": policy_id})
        if policy is None or policy.get("activeAttemptId"):
            raise RuntimeError("The stale active quiz attempt could not be cleared.")

    return policy


def _student_submissions(user, course_id, course, assignments=None, projection=None):
    assignment_ids = []
    for assignment in (
        assignments if assignments is not None
        else _course_assignments(course_id, course)
    ):
        assignment_id = assignment.get("_id") or assignment.get("id")
        if assignment_id:
            assignment_ids.append(str(assignment_id))
    if not assignment_ids:
        return []
    user_query = _user_query(user)
    assignment_query = {
        "$or": [
            {"assignmentId": {"$in": assignment_ids}},
            {"assignment_id": {"$in": assignment_ids}},
        ]
    }
    records = []
    for name in ("assignment_submissions", "submissions"):
        cursor = collection(name).find(
            _combine(user_query, assignment_query),
            projection,
        ) if projection is not None else collection(name).find(
            _combine(user_query, assignment_query)
        )
        records.extend(list(cursor.limit(200)))
    unique = {}
    for record in records:
        unique[str(record.get("_id"))] = _document(record)
    return list(unique.values())


def _student_certificate_quiz_attempts(user, course_id, quizzes):
    quiz_ids = list(dict.fromkeys(
        str(quiz.get("_id") or quiz.get("id"))
        for quiz in quizzes
        if quiz.get("_id") or quiz.get("id")
    ))
    if not quiz_ids:
        return []
    quiz_query_ids = list(quiz_ids)
    quiz_query_ids.extend(
        object_id
        for quiz_id in quiz_ids
        if (object_id := _object_id(quiz_id)) is not None
    )
    quiz_query = {
        "$or": [
            {"quizId": {"$in": quiz_query_ids}},
            {"quiz_id": {"$in": quiz_query_ids}},
        ]
    }
    return list(collection("quiz_attempts").find(
        _combine(_user_query(user), _course_query(course_id), quiz_query),
        {"quizId": 1, "quiz_id": 1, "status": 1, "passed": 1},
    ))


def _student_results_quiz_attempts(user, course_id):
    query = _combine(_user_query(user), _course_query(course_id))
    projection = {
        "quizId": 1,
        "quiz_id": 1,
        "status": 1,
        "submittedAt": 1,
        "updatedAt": 1,
        "createdAt": 1,
        "passed": 1,
        "scorePercentage": 1,
        "totalPoints": 1,
        "earnedPoints": 1,
    }
    return [
        _document(item)
        for item in collection("quiz_attempts").find(query, projection)
        .sort("createdAt", -1)
        .limit(200)
    ]


def _is_hustler_user(user):
    return is_hustler_account({
        "role": getattr(user, "role", None),
        "accountType": getattr(user, "account_type", None),
        "studentType": getattr(user, "student_type", None),
    })


def _assignment_policy_states(user, course_id, course, enrollment, assignments=None):
    if not _is_hustler_user(user) or course is None:
        return {}
    policies = collection("assignment_attempt_policies")
    submission_collections = [
        collection("submissions"),
        collection("assignment_submissions"),
    ]
    now = datetime.now(timezone.utc)
    states = {}
    for assignment in (
        assignments if assignments is not None
        else _course_assignments(course_id, course)
    ):
        assignment_id = assignment.get("_id") or assignment.get("id")
        if not assignment_id:
            continue
        policy = get_assignment_policy(
            policies,
            submission_collections,
            user.id,
            course_id,
            assignment_id,
            enrollment,
            now=now,
        )
        states[str(assignment_id)] = assignment_policy_status(policy, now=now)
    return states


def _attach_assignment_policy_states(course, states):
    if not course or not states:
        return course

    def attach(assignment):
        if not isinstance(assignment, dict):
            return
        assignment_id = assignment.get("_id") or assignment.get("id")
        state = states.get(str(assignment_id)) if assignment_id else None
        if state is not None:
            assignment["attemptState"] = state

    for assignment in course.get("assignments", []) or []:
        attach(assignment)
    for module in course.get("modules", []) or []:
        if not isinstance(module, dict):
            continue
        for assignment in module.get("assignments", []) or []:
            attach(assignment)
        for item in module.get("contentItems", []) or []:
            if isinstance(item, dict) and str(item.get("type", "")).lower() == "assignment":
                attach(item)
    return course


def _ensure_question_ids(questions):
    seen = set()
    changed = False
    for question in questions:
        if not isinstance(question, dict):
            continue
        question_id = _object_id(question.get("_id") or question.get("id"))
        if question_id is None or str(question_id) in seen:
            question_id = ObjectId()
        if question.get("_id") != question_id:
            question["_id"] = question_id
            changed = True
        seen.add(str(question_id))
    return changed


def _ensure_attempt_question_ids(attempt):
    questions = [
        dict(question)
        for question in attempt.get("questions", [])
        if isinstance(question, dict)
    ]
    if not _ensure_question_ids(questions):
        return attempt
    return collection("quiz_attempts").find_one_and_update(
        {"_id": attempt["_id"], "status": "started"},
        {"$set": {"questions": questions}},
        return_document=ReturnDocument.AFTER,
    )


def _student_quiz_attempts(user, course_id):
    query = _combine(_user_query(user), _course_query(course_id))
    attempts = []
    for item in collection("quiz_attempts").find(query).sort("createdAt", -1).limit(200):
        if item.get("status") == "started":
            item = _ensure_attempt_question_ids(item)
            if item is None:
                continue
        record = _document(item)
        for question in record.get("questions", []) or []:
            if isinstance(question, dict):
                for key in ("correctOptionIndices", "correctOptionIndex", "correctAnswer", "correctAnswerIndex", "answer"):
                    question.pop(key, None)
        attempts.append(record)
    return attempts


def _enrollment_query(user, enrollment_id=None, course_id=None):
    filters = [_user_query(user)]
    if enrollment_id:
        object_id = _object_id(enrollment_id)
        if object_id is None:
            return None
        filters.append({"_id": object_id})
    if course_id:
        filters.append(_course_query(course_id))
    return _combine(*filters)


def _owned_enrollment(user, enrollment_id, course_id=None):
    query = _enrollment_query(user, enrollment_id=enrollment_id, course_id=course_id)
    if query is None:
        return None
    return collection("enrollments").find_one(query)


def _enrollment_course_id(enrollment):
    value = enrollment.get("courseId", enrollment.get("course_id"))
    if isinstance(value, dict):
        return value.get("_id") or value.get("id")
    return value


def _decorate_enrollment(user, enrollment):
    result = _document(enrollment)
    course_id = _enrollment_course_id(enrollment)
    course = _course_document(course_id) if course_id else None
    public_course = _public_course(course) if course else None
    assignment_submissions = _student_submissions(user, course_id, course) if course_id else []
    quiz_attempts = _student_quiz_attempts(user, course_id) if course_id else []
    if public_course and _is_hustler_user(user):
        states = _assignment_policy_states(user, course_id, course, enrollment)
        _attach_assignment_policy_states(public_course, states)
        for submission in assignment_submissions:
            assignment_id = submission.get("assignmentId") or submission.get("assignment_id")
            if assignment_id and str(assignment_id) in states:
                submission["attemptState"] = states[str(assignment_id)]
    progress = calculate_course_progress(
        _course_activity_definitions(course_id, course),
        enrollment,
        quiz_attempts,
        assignment_submissions,
    )
    progress_fields = _persist_course_progress(
        enrollment,
        progress,
        student=user,
        course=course,
    )
    result["courseId"] = public_course if public_course else _id_value(
        enrollment.get("courseId", enrollment.get("course_id"))
    )
    result.update(progress_fields)
    result["assignmentSubmissions"] = assignment_submissions
    result["quizAttempts"] = quiz_attempts
    return result


def _course_progress_fields(enrollment, progress):
    status_value = "completed" if progress["status"] == "completed" else enrollment.get("status")
    if status_value == "completed" and progress["status"] != "completed":
        status_value = "in-progress"
    fields = {
        "courseProgress": progress["percentage"],
        "status": status_value or "in-progress",
    }
    if fields["status"] == "completed":
        fields["completedAt"] = enrollment.get("completedAt") or datetime.now(timezone.utc)
    return fields


def _send_course_completion_email(student, course, enrollment, completed_at):
    student_id = getattr(student, "id", None)
    if isinstance(student, dict):
        student_id = student.get("_id") or student.get("id")
    course_id = _enrollment_course_id(enrollment)
    if not student_id or not course_id:
        logger.error("Course completion email could not be prepared because student or course identity is missing.")
        return
    try:
        certificate = collection("certificates").find_one(
            _combine(_user_query(student), _course_query(course_id))
        )
    except PyMongoError as exc:
        logger.error(
            "Course completion was saved, but certificate availability could not be checked (error type %s).",
            type(exc).__name__,
            extra={"student_id": str(student_id), "course_id": str(course_id)},
        )
        return
    certificate_available = certificate is not None
    certificate_url = (
        f"{settings.FRONTEND_URL}/student/certificates"
        if certificate_available
        else None
    )
    try:
        send_course_completed_email(
            student=student,
            course_name=course.get("title") or course.get("name") or "Course",
            completed_at=completed_at,
            certificate_available=certificate_available,
            certificate_url=certificate_url,
            event_key=f"course-completed:{student_id}:{course_id}",
        )
    except EmailVerificationConfigurationError as exc:
        logger.error(
            "Course completion was saved, but its email is not configured: %s",
            str(exc),
            extra={"student_id": str(student_id), "course_id": str(course_id)},
        )
    except EmailNotificationDeliveryError as exc:
        logger.error(
            "Course completion was saved, but its email was not accepted: %s",
            str(exc),
            extra={"student_id": str(student_id), "course_id": str(course_id)},
        )
    except PyMongoError as exc:
        logger.error(
            "Course completion was saved, but its email delivery record could not be saved (error type %s).",
            type(exc).__name__,
            extra={"student_id": str(student_id), "course_id": str(course_id)},
        )


def _resolved_student_id(student_or_id, enrollment=None):
    candidate = student_or_id
    if isinstance(candidate, dict):
        candidate = candidate.get("_id") or candidate.get("id")
    elif hasattr(candidate, "id"):
        candidate = getattr(candidate, "id")
    if not candidate and isinstance(enrollment, dict):
        candidate = enrollment.get("studentId") or enrollment.get("student_id")
    if candidate is None:
        return None
    text = str(candidate).strip()
    return text or None


def _award_completed_course_skills(student, course, *, enrollment=None, completed_at=None):
    """Automatically append unique skills from a completed course to the student's profile."""
    if not isinstance(course, dict):
        return []
    course_skills = _recommendation_values(course, "skills")
    if not course_skills:
        return []
    student_id = _resolved_student_id(student, enrollment)
    if not student_id:
        return []

    try:
        profiles = collection("student_profiles")
        profile = profiles.find_one({"studentId": student_id})
        raw_skills = profile.get("skills") if isinstance(profile, dict) else []
        existing_skills = list(raw_skills) if isinstance(raw_skills, list) else []

        seen_keys = set()
        for item in existing_skills:
            name = item.get("name") if isinstance(item, dict) else item
            if isinstance(name, str) and name.strip():
                seen_keys.add(_recommendation_key(name))

        now = datetime.now(timezone.utc)
        earned_at = completed_at or now
        course_id = _id_value(course.get("_id") or course.get("id"))
        course_title = str(course.get("title") or course.get("name") or "").strip()
        course_category = str(course.get("category") or "").strip()

        added_skills = []
        for skill_name in course_skills:
            skill_key = _recommendation_key(skill_name)
            if not skill_key or skill_key in seen_keys:
                continue
            seen_keys.add(skill_key)
            added_skills.append({
                "_id": f"course-skill:{skill_key}",
                "name": skill_name,
                "category": course_category or "Course Skill",
                "source": "course_completion",
                "courseId": str(course_id) if course_id is not None else "",
                "courseTitle": course_title,
                "earnedAt": earned_at,
            })

        if not added_skills:
            return []

        profiles.update_one(
            {"studentId": student_id},
            {
                "$set": {
                    "studentId": student_id,
                    "skills": [*existing_skills, *added_skills],
                    "updatedAt": now,
                },
                "$setOnInsert": {"createdAt": now},
            },
            upsert=True,
        )
        return added_skills
    except PyMongoError:
        logger.exception(
            "Course completion was saved, but course skills could not be added to the student profile.",
            extra={"student_id": student_id},
        )
        return []


def _persist_course_progress(
    enrollment,
    progress,
    *,
    student=None,
    course=None,
    notify_completion=True,
):
    fields = _course_progress_fields(enrollment, progress)
    was_completed = str(enrollment.get("status") or "").strip().lower() == "completed"
    if any(enrollment.get(key) != value for key, value in fields.items()):
        if enrollment.get("_id") is None:
            raise RuntimeError("The enrollment could not be updated with course progress.")
        result = collection("enrollments").update_one(
            {"_id": enrollment["_id"]},
            {"$set": fields},
        )
        if isinstance(getattr(result, "matched_count", None), int) and result.matched_count == 0:
            raise RuntimeError("The enrollment could not be updated with course progress.")
        if (
            notify_completion
            and not was_completed
            and fields["status"] == "completed"
            and student is not None
            and course is not None
        ):
            _send_course_completion_email(
                student,
                course,
                {**enrollment, **fields},
                fields["completedAt"],
            )
    if fields["status"] == "completed" and course is not None:
        _award_completed_course_skills(
            student,
            course,
            enrollment=enrollment,
            completed_at=fields.get("completedAt"),
        )
    return fields


def refresh_course_progress(user_id, enrollment, course, *, student=None):
    course_id = _enrollment_course_id(enrollment)
    quiz_attempts = _student_quiz_attempts(user_id, course_id) if course_id else []
    assignment_submissions = _student_submissions(user_id, course_id, course) if course_id else []
    progress = calculate_course_progress(
        _course_activity_definitions(course_id, course),
        enrollment,
        quiz_attempts,
        assignment_submissions,
    )
    return {
        **progress,
        **_persist_course_progress(
            enrollment,
            progress,
            student=student,
            course=course,
        ),
    }


def _active_user(request):
    if getattr(request.user, "role", None) != "student":
        return Response(
            {"message": "Student account access is required."},
            status=status.HTTP_403_FORBIDDEN,
        )
    return None


def _public_assignment(assignment):
    result = _document(assignment)
    result.setdefault("title", result.get("name", "Assignment"))
    result.setdefault("courseId", result.get("course_id"))
    return result


def _activity_date(value):
    try:
        return date.fromisoformat(value)
    except (TypeError, ValueError):
        return None


class StudentAPIView(APIView):
    permission_classes = [IsAuthenticated]

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        denied = _active_user(request)
        if denied:
            self.permission_denied(request, message=denied.data["message"])
        approval_error = hustler_access_error(request.user)
        if approval_error:
            self.permission_denied(request, message=approval_error)


class EnrollmentListCreateView(StudentAPIView):
    parser_classes = [JSONParser]

    def get(self, request):
        try:
            enrollments = collection("enrollments").find(_user_query(request.user)).sort(
                "createdAt", -1
            ).limit(200)
            decorated = [_decorate_enrollment(request.user, item) for item in enrollments]
        except (AssignmentPolicyError, PyMongoError, RuntimeError):
            logger.exception("Could not load Hustler assignment deadlines and attempt status.")
            return Response(
                {"message": "Course enrollment data could not be loaded. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        return Response({
            "enrollments": decorated
        })

    def post(self, request):
        course_id = request.data.get("courseId")
        course = _course_document(course_id) if course_id else None
        if course is None or not _is_published(course, request.user):
            return Response(
                {"message": "This course is not available for enrollment."},
                status=status.HTTP_404_NOT_FOUND,
            )
        normalized_course_id = str(course["_id"])
        existing = collection("enrollments").find_one(
            _enrollment_query(request.user, course_id=normalized_course_id)
        )
        if existing:
            try:
                decorated = _decorate_enrollment(request.user, existing)
            except (AssignmentPolicyError, PyMongoError, RuntimeError):
                logger.exception("Could not load Hustler assignment deadlines and attempt status.")
                return Response(
                    {"message": "Course enrollment data could not be loaded. Please try again."},
                    status=status.HTTP_503_SERVICE_UNAVAILABLE,
                )
            return Response({"enrollment": decorated})
        now = datetime.now(timezone.utc)
        document = {
            "studentId": request.user.id,
            "courseId": normalized_course_id,
            "status": "in-progress",
            "courseProgress": 0,
            "completedLessonIds": [],
            "startedLessonIds": [],
            "lessonPlaybackPositions": {},
            "lessonWatchedPositions": {},
            "createdAt": now,
            "updatedAt": now,
        }
        try:
            result = collection("enrollments").insert_one(document)
        except DuplicateKeyError:
            existing = collection("enrollments").find_one(
                _enrollment_query(request.user, course_id=normalized_course_id)
            )
            if existing is None:
                raise
            try:
                decorated = _decorate_enrollment(request.user, existing)
            except (AssignmentPolicyError, PyMongoError, RuntimeError):
                logger.exception("Could not load Hustler assignment deadlines and attempt status.")
                return Response(
                    {"message": "Course enrollment data could not be loaded. Please try again."},
                    status=status.HTTP_503_SERVICE_UNAVAILABLE,
                )
            return Response({"enrollment": decorated})
        document["_id"] = result.inserted_id
        if _is_hustler_user(request.user):
            _create_notification_best_effort(
                recipient_id=request.user.id,
                event_key=f"course-assigned:{request.user.id}:{result.inserted_id}",
                notification_type="course_assigned",
                title="New course added",
                message=f"You are now enrolled in {course.get('title') or course.get('name') or 'a course'}.",
                link=f"/student/course/{normalized_course_id}/learn",
                metadata={
                    "courseId": normalized_course_id,
                    "enrollmentId": str(result.inserted_id),
                },
            )
        try:
            decorated = _decorate_enrollment(request.user, document)
        except (AssignmentPolicyError, PyMongoError, RuntimeError):
            logger.exception("Could not load Hustler assignment deadlines and attempt status.")
            return Response(
                {"message": "Your enrollment was created, but assignment status could not be loaded. Please refresh."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        return Response(
            {"enrollment": decorated},
            status=status.HTTP_201_CREATED,
        )


class EnrollmentProgressView(StudentAPIView):
    parser_classes = [JSONParser]

    def patch(self, request, enrollment_id):
        enrollment = _owned_enrollment(request.user, enrollment_id)
        if enrollment is None:
            return Response({"message": "Enrollment not found."}, status=status.HTTP_404_NOT_FOUND)
        lesson_id = str(request.data.get("lessonId", "")).strip()
        if not lesson_id:
            return Response({"message": "Lesson ID is required."}, status=status.HTTP_400_BAD_REQUEST)
        course_id = _enrollment_course_id(enrollment)
        course = _course_document(course_id)
        lesson_ids = {
            str(lesson.get("_id"))
            for lesson in _course_lessons(course or {})
            if lesson.get("_id")
        }
        if lesson_ids and lesson_id not in lesson_ids:
            return Response({"message": "Lesson does not belong to this course."}, status=status.HTTP_400_BAD_REQUEST)

        updates = {}
        position = request.data.get("positionSeconds")
        if position is not None:
            try:
                position = float(position)
            except (TypeError, ValueError):
                return Response({"message": "Playback position must be numeric."}, status=status.HTTP_400_BAD_REQUEST)
            if position < 0:
                return Response({"message": "Playback position cannot be negative."}, status=status.HTTP_400_BAD_REQUEST)
            updates[f"lessonPlaybackPositions.{lesson_id}"] = position
            watched = float(enrollment.get("lessonWatchedPositions", {}).get(lesson_id, 0) or 0)
            updates[f"lessonWatchedPositions.{lesson_id}"] = max(watched, position)
        if request.data.get("started") is True:
            updates["startedLessonIds"] = sorted(set(enrollment.get("startedLessonIds", [])) | {lesson_id})
        completed_ids = set(map(str, enrollment.get("completedLessonIds", [])))
        if request.data.get("completed") is True:
            try:
                duration = float(request.data.get("videoDurationSeconds", 0))
                completed_position = float(request.data.get("positionSeconds", 0))
            except (TypeError, ValueError):
                return Response({"message": "Video completion details are invalid."}, status=status.HTTP_400_BAD_REQUEST)
            if duration <= 0 or completed_position + 1 < duration:
                return Response({"message": "Watch the entire video before completing this lesson."}, status=status.HTTP_400_BAD_REQUEST)
            completed_ids.add(lesson_id)
            updates["completedLessonIds"] = sorted(completed_ids)
            updates["startedLessonIds"] = sorted(set(enrollment.get("startedLessonIds", [])) | {lesson_id})
        elif request.data.get("completed") is False:
            completed_ids.discard(lesson_id)
            updates["completedLessonIds"] = sorted(completed_ids)
        progress_enrollment = {
            **enrollment,
            "completedLessonIds": sorted(completed_ids),
            "startedLessonIds": updates.get(
                "startedLessonIds",
                enrollment.get("startedLessonIds", []),
            ),
        }
        try:
            progress = calculate_course_progress(
                _course_activity_definitions(course_id, course),
                progress_enrollment,
                _student_quiz_attempts(request.user, course_id),
                _student_submissions(request.user, course_id, course),
            )
        except (PyMongoError, RuntimeError):
            logger.exception("Could not recalculate course progress after lesson activity.")
            return Response(
                {"message": "Course progress could not be updated. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        updates.update(_course_progress_fields(enrollment, progress))
        updates["updatedAt"] = datetime.now(timezone.utc)
        updated = collection("enrollments").find_one_and_update(
            {"_id": enrollment["_id"], **_user_query(request.user)},
            {"$set": updates},
            return_document=ReturnDocument.AFTER,
        )
        was_completed = str(enrollment.get("status") or "").strip().lower() == "completed"
        if (
            updated is not None
            and updates.get("status") == "completed"
        ):
            if not was_completed:
                _send_course_completion_email(
                    request.user,
                    course,
                    updated,
                    updated.get("completedAt") or updates.get("completedAt"),
                )
            _award_completed_course_skills(
                request.user,
                course,
                enrollment=updated,
                completed_at=updated.get("completedAt") or updates.get("completedAt"),
            )
        updated = updated or {**enrollment, **updates}
        return Response({
            "maxPositionSeconds": updates.get(
                f"lessonWatchedPositions.{lesson_id}",
                enrollment.get("lessonWatchedPositions", {}).get(lesson_id, 0),
            ),
            "lessonPlaybackPositions": updated.get("lessonPlaybackPositions", {}),
            "lessonWatchedPositions": updated.get("lessonWatchedPositions", {}),
            "completedLessonIds": updated.get("completedLessonIds", []),
            "status": updated.get("status", "in-progress"),
            "courseProgress": updated.get("courseProgress", 0),
        })


class EnrollmentLearningActivityView(StudentAPIView):
    parser_classes = [JSONParser]

    def post(self, request, enrollment_id):
        enrollment = _owned_enrollment(request.user, enrollment_id)
        if enrollment is None:
            return Response({"message": "Enrollment not found."}, status=status.HTTP_404_NOT_FOUND)
        lesson_id = str(request.data.get("lessonId", "")).strip()
        try:
            seconds = int(request.data.get("seconds"))
        except (TypeError, ValueError):
            seconds = 0
        activity_date = _activity_date(request.data.get("activityDate"))
        if not lesson_id or not 1 <= seconds <= 60 or activity_date is None:
            return Response({"message": "Learning activity details are invalid."}, status=status.HTTP_400_BAD_REQUEST)
        query = {
            "studentId": request.user.id,
            "activityDate": activity_date.isoformat(),
            "lessonId": lesson_id,
        }
        collection("learning_activity").update_one(
            query,
            {
                "$inc": {"seconds": seconds},
                "$set": {"updatedAt": datetime.now(timezone.utc)},
                "$setOnInsert": {"createdAt": datetime.now(timezone.utc)},
            },
            upsert=True,
        )
        return Response({"recorded": True, "seconds": seconds})


def _recommendation_values(course, field):
    value = course.get(field)
    if isinstance(value, str):
        value = [value]
    if not isinstance(value, (list, tuple)):
        return []

    values = []
    seen = set()
    for item in value:
        if not isinstance(item, str):
            continue
        cleaned = item.strip()
        key = re.sub(r"\s+", " ", cleaned.casefold())
        if cleaned and key not in seen:
            seen.add(key)
            values.append(cleaned)
    return values


def _recommendation_key(value):
    return re.sub(r"\s+", " ", value.strip().casefold())


def _recommendation_topic_keys(course):
    values = [
        value
        for field in ("skills", "learningObjectives", "learningOutcomes", "topics", "tags")
        for value in _recommendation_values(course, field)
    ]
    for field in ("category", "title", "name", "description"):
        value = course.get(field)
        if isinstance(value, str) and value.strip():
            values.append(value.strip())

    ignored_words = {
        "about", "after", "also", "and", "are", "because", "been", "being", "build",
        "can", "course", "courses", "develop", "for", "from", "have", "how", "into",
        "its", "learn", "learning", "more", "our", "practice", "the", "their", "these",
        "this", "those", "through", "using", "what", "when", "where", "which", "will",
        "with", "you", "your",
    }
    terms = set()
    for value in values:
        normalized = _recommendation_key(value)
        if normalized:
            terms.add(normalized)
        terms.update(
            word
            for word in re.findall(r"[a-z0-9+#]+", normalized)
            if len(word) > 2 and word not in ignored_words
        )
    return terms


def _is_beginner_course(course):
    difficulty = course.get("difficulty") or course.get("level")
    if not isinstance(difficulty, str):
        return False
    labels = set(re.findall(r"[a-z]+", difficulty.casefold()))
    return bool(labels & {
        "beginner", "introductory", "foundation", "foundational", "basic", "easy", "entry",
    })


class CourseRecommendationsView(StudentAPIView):
    def get(self, request):
        all_courses = list(collection("courses").find().limit(500))
        courses = [item for item in all_courses if _is_published(item, request.user)]
        course_by_id = {
            str(item["_id"]): item
            for item in all_courses
            if item.get("_id") is not None
        }
        enrollments = list(collection("enrollments").find(_user_query(request.user)).limit(500))
        enrolled_ids = set()
        completed_ids = set()
        completed_courses = []
        seen_completed_courses = set()
        for enrollment in enrollments:
            course_id = _enrollment_course_id(enrollment)
            if not course_id:
                continue
            course_key = str(course_id)
            enrolled_ids.add(course_key)
            try:
                progress = float(enrollment.get("courseProgress", 0) or 0)
            except (TypeError, ValueError):
                progress = 0
            is_completed = (
                str(enrollment.get("status", "")).strip().lower() == "completed"
                or progress >= 100
            )
            if is_completed:
                completed_ids.add(course_key)
                course = course_by_id.get(course_key)
                if course is not None and course_key not in seen_completed_courses:
                    seen_completed_courses.add(course_key)
                    completed_courses.append(course)

        completed_course_contexts = []
        for completed_course in completed_courses:
            category = completed_course.get("category")
            completed_course_contexts.append({
                "course": completed_course,
                "skills": {
                    _recommendation_key(skill)
                    for skill in _recommendation_values(completed_course, "skills")
                },
                "category": category,
                "categoryKey": (
                    _recommendation_key(category)
                    if isinstance(category, str) and category.strip()
                    else ""
                ),
                "tags": {
                    _recommendation_key(tag)
                    for tag in _recommendation_values(completed_course, "tags")
                },
                "topics": _recommendation_topic_keys(completed_course),
            })
        acquired_skill_keys = {
            skill
            for context in completed_course_contexts
            for skill in context["skills"]
        }
        acquired_topic_keys = {
            topic
            for context in completed_course_contexts
            for topic in context["topics"]
        }
        available = [item for item in courses if str(item["_id"]) not in enrolled_ids]
        if not completed_courses:
            beginner_courses = [item for item in available if _is_beginner_course(item)]
            if beginner_courses:
                available = beginner_courses

        ranked_recommendations = []
        for index, course in enumerate(available):
            course_skills = _recommendation_values(course, "skills")
            course_topic_keys = _recommendation_topic_keys(course)
            related_skills = [
                skill for skill in course_skills
                if _recommendation_key(skill) in acquired_skill_keys
            ]
            new_skills = [
                skill for skill in course_skills
                if _recommendation_key(skill) not in acquired_skill_keys
            ]
            course_category = course.get("category")
            category_key = (
                _recommendation_key(course_category)
                if isinstance(course_category, str) and course_category.strip()
                else ""
            )
            course_tags = {
                _recommendation_key(tag)
                for tag in _recommendation_values(course, "tags")
            }
            related_courses = []
            continues_category = False
            score = min(len(new_skills), 5) * 0.5
            beginner_course = _is_beginner_course(course)
            if not completed_courses and beginner_course:
                score += 10

            for completed_context in completed_course_contexts:
                completed_course = completed_context["course"]
                completed_skills = completed_context["skills"]
                shared_skills = [
                    skill for skill in course_skills
                    if _recommendation_key(skill) in completed_skills
                ]
                same_category = bool(
                    category_key
                    and completed_context["categoryKey"] == category_key
                )
                shared_tags = course_tags & completed_context["tags"]
                shared_topics = course_topic_keys & completed_context["topics"]
                relevance = (
                    len(shared_skills) * 4
                    + int(same_category) * 2
                    + len(shared_tags)
                    + min(len(shared_topics), 4)
                )
                if not relevance:
                    continue
                continues_category = continues_category or same_category
                score += relevance
                completed_course_id = completed_course.get("_id")
                title = completed_course.get("title") or completed_course.get("name") or "Course"
                if shared_skills:
                    complements = f"Shares course-listed skills: {', '.join(shared_skills)}."
                elif same_category:
                    complements = f"Continues learning in {course_category}."
                elif shared_topics:
                    complements = "Builds on related course topics and learning outcomes."
                else:
                    complements = "Connects through topics listed in both courses."
                related_courses.append({
                    "id": str(completed_course_id),
                    "title": title,
                    "complements": complements,
                    "relevance": relevance,
                })

            if completed_courses and not related_courses:
                continue

            related_courses.sort(key=lambda item: (-item["relevance"], item["title"].casefold()))
            related_courses = [
                {key: value for key, value in item.items() if key != "relevance"}
                for item in related_courses[:3]
            ]
            reason_parts = []
            if related_skills:
                reason_parts.append(
                    f"Builds on skills from your previous learning: {', '.join(related_skills)}."
                )
            elif continues_category:
                reason_parts.append(f"Continues your previous learning in {course_category}.")
            elif related_courses:
                reason_parts.append("Builds on topics and learning outcomes from your previous learning.")
            if not completed_courses:
                if beginner_course:
                    reason_parts.append("Recommended as an introductory course based on its listed difficulty.")
                else:
                    reason_parts.append("Recommended from the available course catalog.")
            if new_skills:
                if completed_courses:
                    reason_parts.append(
                        f"Also covers skills not listed in your previous learning: {', '.join(new_skills)}."
                    )
                else:
                    reason_parts.append(f"Course-listed skills include: {', '.join(new_skills)}.")

            public = _public_course(course)
            recommendation = {
                **public,
                "id": public["_id"],
                "title": public.get("title", "Course"),
                "category": public.get("category") or "",
                "difficulty": public.get("difficulty") or "",
                "thumbnailUrl": public.get("thumbnailUrl") or public.get("thumbnail_url"),
                "estimatedDurationMinutes": public.get("estimatedDurationMinutes", 0),
                "basedOnCourses": related_courses,
                "relatedSkills": related_skills,
                "newSkills": new_skills,
                "why": " ".join(reason_parts),
            }
            ranked_recommendations.append((score, index, recommendation))

        ranked_recommendations.sort(key=lambda item: (-item[0], item[1]))
        recommendations = [item[2] for item in ranked_recommendations[:20]]
        published_course_ids = {str(item["_id"]) for item in courses}
        return Response({
            "recommendations": recommendations,
            "completedCourseCount": len(completed_courses),
            "availableCourseCount": len(courses),
            "allAvailableCoursesCompleted": bool(courses) and published_course_ids.issubset(completed_ids),
        })


class StudentCourseListView(APIView):
    permission_classes = [IsAuthenticated]

    @extend_schema(operation_id="student_courses_list")
    def get(self, request):
        course_cursor = collection("courses").find()
        if getattr(request.user, "account_type", None) != "hustler":
            course_cursor = course_cursor.limit(100)
        documents = list(course_cursor)
        if request.user.role != "student":
            return Response([serialize_document(item) for item in documents])
        if is_hustler_account(request.user) and hustler_access_error(request.user):
            return Response({
                "courses": [
                    preview_course
                    for item in documents
                    if _is_published(item, request.user)
                    for preview_course in [public_preview_course(item)]
                    if preview_course["previewVideos"]
                ]
            })
        courses = [
            _public_course(item)
            for item in documents
            if _is_published(item, request.user)
        ]
        return Response({"courses": courses})


class PreviewCourseListView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        if request.user.role != "student" or not is_hustler_account(request.user):
            return Response(
                {"message": "Pending Hustler access is required."},
                status=status.HTTP_403_FORBIDDEN,
            )
        if hustler_access_error(request.user) is None:
            return Response(
                {"message": "Preview access is only available before approval."},
                status=status.HTTP_403_FORBIDDEN,
            )

        courses = []
        for course in collection("courses").find().limit(500):
            if not _is_published(course, request.user):
                continue
            preview_course = public_preview_course(course)
            if preview_course["previewVideos"]:
                courses.append(preview_course)
        return Response({"courses": courses})


@extend_schema(exclude=True)
class StudentCourseListNoSlashView(StudentCourseListView):
    pass


class StudentLearningSummaryView(StudentAPIView):
    def get(self, request):
        enrollments = list(collection("enrollments").find(_user_query(request.user)).limit(500))
        completed_lessons = 0
        total_lessons = 0
        in_progress_lessons = 0
        completed_courses = 0
        pending_assignments = 0
        for enrollment in enrollments:
            course_id = _enrollment_course_id(enrollment)
            course = _course_document(course_id) if course_id else None
            lessons = _course_lessons(course or {})
            completed_ids = set(map(str, enrollment.get("completedLessonIds", [])))
            completed = sum(1 for lesson in lessons if str(lesson.get("_id")) in completed_ids)
            total_lessons += len(lessons)
            completed_lessons += completed
            started_ids = set(map(str, enrollment.get("startedLessonIds", [])))
            in_progress_lessons += sum(
                1 for lesson in lessons
                if str(lesson.get("_id")) in started_ids and str(lesson.get("_id")) not in completed_ids
            )
            if course:
                try:
                    course_progress = refresh_course_progress(
                        request.user.id,
                        enrollment,
                        course,
                        student=request.user,
                    )
                except (AssignmentPolicyError, PyMongoError, RuntimeError):
                    logger.exception("Could not recalculate course progress for the learning summary.")
                    return Response(
                        {"message": "Course progress could not be loaded. Please try again."},
                        status=status.HTTP_503_SERVICE_UNAVAILABLE,
                    )
                if course_progress["status"] == "completed":
                    completed_courses += 1
                submissions = _student_submissions(request.user, course_id, course)
                submitted_ids = {
                    str(item.get("assignmentId") or item.get("assignment_id"))
                    for item in submissions
                    if item.get("status") not in {"returned", "resubmit"}
                }
                pending_assignments += sum(
                    1 for assignment in _course_assignments(course_id, course)
                    if str(assignment.get("_id") or assignment.get("id")) not in submitted_ids
                )
            elif enrollment.get("status") == "completed":
                completed_courses += 1
        total_days = {
            item.get("activityDate") or item.get("date")
            for item in collection("learning_activity").find(_user_query(request.user)).limit(1000)
            if int(item.get("seconds", 0) or 0) > 0
        }
        today = datetime.now(timezone.utc).date()
        learning_streak = 0
        cursor = today
        while cursor.isoformat() in total_days:
            learning_streak += 1
            cursor -= timedelta(days=1)
        return Response({"summary": {
            "enrolledCourses": len(enrollments),
            "pendingAssignments": pending_assignments,
            "completedCourses": completed_courses,
            "learningStreak": learning_streak,
            "completedLessons": completed_lessons,
            "inProgressLessons": in_progress_lessons,
            "notStartedLessons": max(0, total_lessons - completed_lessons - in_progress_lessons),
            "totalLessons": total_lessons,
            "completionPercentage": round(completed_lessons * 100 / total_lessons) if total_lessons else 0,
        }})


class StudentLearningActivityView(StudentAPIView):
    def get(self, request):
        start = _activity_date(request.query_params.get("start"))
        end = _activity_date(request.query_params.get("end"))
        if start is None or end is None or end < start or (end - start).days > 120:
            return Response({"message": "A valid activity date range is required."}, status=status.HTTP_400_BAD_REQUEST)
        days = {}
        cursor = start
        while cursor <= end:
            days[cursor.isoformat()] = {"date": cursor.isoformat(), "seconds": 0, "videosWatched": 0, "lessonsCompleted": 0, "_lessons": set()}
            cursor += timedelta(days=1)
        for item in collection("learning_activity").find(_user_query(request.user)).limit(5000):
            key = item.get("activityDate") or item.get("date")
            if key not in days:
                continue
            day = days[key]
            day["seconds"] += int(item.get("seconds", 0) or 0)
            if item.get("lessonId"):
                day["_lessons"].add(str(item["lessonId"]))
            if item.get("type") == "lesson_completed":
                day["lessonsCompleted"] += 1
        for day in days.values():
            day["videosWatched"] = len(day.pop("_lessons"))
        return Response({"days": list(days.values())})


def _student_profile_document(request_user):
    profile = collection("student_profiles").find_one({"studentId": request_user.id})
    if profile is not None:
        return profile
    user = collection("users").find_one({"_id": _object_id(request_user.id)})
    if user is None:
        return {}
    return {
        "studentId": request_user.id,
        "headline": user.get("headline", ""),
        "bio": user.get("bio", ""),
        "location": user.get("location", ""),
        "phone": user.get("phone", ""),
        "skills": [],
        "projects": [],
        "experience": [],
        "education": [],
        "externalCertifications": [],
        "careerInterests": {},
        "socialLinks": {},
    }


def _profile_completion(account, profile):
    steps = [
        ("photo", "Profile Photo", 10, bool(str(account.get("avatarUrl") or "").strip()), "Upload a professional profile photo."),
        ("headline", "Professional Headline", 15, bool(str(profile.get("headline") or account.get("headline") or "").strip()), "Add a headline for your career identity."),
        ("bio", "Professional Bio", 10, bool(str(profile.get("bio") or account.get("bio") or "").strip()), "Write a short professional bio."),
        ("contact", "Location & Phone", 10, bool(str(profile.get("location") or account.get("location") or "").strip() or str(profile.get("phone") or account.get("phone") or "").strip()), "Provide your location or phone number."),
        ("skills", "Technical Skills (3+)", 15, len(profile.get("skills", []) if isinstance(profile.get("skills", []), list) else []) >= 3, "Complete courses to earn at least 3 technical skills."),
        ("projects", "Projects & Portfolio", 15, len(profile.get("projects", []) if isinstance(profile.get("projects", []), list) else []) >= 1, "Add at least one project."),
        ("education", "Education Details", 15, len(profile.get("education", []) if isinstance(profile.get("education", []), list) else []) >= 1, "Add an education record."),
        ("social", "Social & Professional Links", 10, any(str(profile.get("socialLinks", {}).get(key) or "").strip() for key in ("linkedin", "github", "portfolio", "other")), "Link your GitHub or LinkedIn profile."),
    ]
    total = sum(item[2] for item in steps)
    earned = sum(item[2] for item in steps if item[3])
    return {
        "percentage": round(earned * 100 / total) if total else 0,
        "steps": [
            {"id": item[0], "title": item[1], "points": item[2], "completed": item[3], "suggestion": item[4]}
            for item in steps
        ],
        "suggestions": [item[4] for item in steps if not item[3]],
    }


class StudentProfileView(StudentAPIView):
    parser_classes = [JSONParser]

    def get(self, request):
        user = collection("users").find_one({"_id": _object_id(request.user.id)})
        if user is None:
            return Response({"message": "Student account could not be found."}, status=status.HTTP_404_NOT_FOUND)
        profile = _student_profile_document(request.user)

        college_id = user.get("collegeId") or user.get("college_id")
        college_name = ""
        if college_id:
            college_values = [college_id]
            college_object_id = _object_id(college_id)
            if college_object_id is not None:
                college_values.append(college_object_id)
            college = collection("colleges").find_one({"_id": {"$in": college_values}})
            if college:
                college_name = college.get("name") or ""

        account = {
            "id": str(user["_id"]),
            "fullName": user.get("fullName") or user.get("name") or "",
            "username": user.get("username") or "",
            "email": user.get("email") or "",
            "emailVerified": user.get("email_verified") is True,
            "studentType": user.get("studentType") or "independent",
            "role": "student",
            "collegeId": str(college_id) if college_id else None,
            "collegeName": college_name or None,
            "department": user.get("department"),
            "batch": user.get("batch"),
            "phone": profile.get("phone") or user.get("phone") or "",
            "avatarUrl": user.get("avatarUrl") or "",
            "headline": profile.get("headline") or user.get("headline") or "",
            "bio": profile.get("bio") or user.get("bio") or "",
            "location": profile.get("location") or user.get("location") or "",
        }

        certificates = []
        for item in collection("certificates").find(_user_query(request.user)).sort("issuedAt", -1).limit(100):
            certificates.append(_document(item))

        enrollments = []
        for item in collection("enrollments").find(_user_query(request.user)).sort("updatedAt", -1).limit(200):
            enrollment = _document(item)
            course = _course_document(enrollment.get("courseId"))
            if course:
                enrollment["courseId"] = {
                    "_id": str(course["_id"]),
                    "title": course.get("title") or course.get("name") or "",
                    "thumbnailUrl": course.get("thumbnailUrl") or "",
                    "category": course.get("category") or "",
                }
            enrollments.append(enrollment)

        public_profile = _document(profile) or {}
        public_profile.setdefault("_id", request.user.id)
        public_profile.setdefault("studentId", request.user.id)
        for key, default in (
            ("skills", []),
            ("projects", []),
            ("experience", []),
            ("education", []),
            ("externalCertifications", []),
            ("careerInterests", {}),
            ("socialLinks", {}),
        ):
            if not isinstance(public_profile.get(key), type(default)):
                public_profile[key] = default

        completion = _profile_completion(account, public_profile)
        return Response({
            "profile": public_profile,
            "account": account,
            "platformCertificates": certificates,
            "enrollments": enrollments,
            "completion": completion,
        })

    def patch(self, request):
        if isinstance(request.data, dict) and "skills" in request.data:
            return Response(
                {"message": "Skills are automatically added when you complete courses and cannot be modified manually."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        allowed_profile_fields = {
            "headline", "bio", "location", "phone", "projects",
            "experience", "education", "externalCertifications",
            "careerInterests", "socialLinks",
        }
        patch = {key: value for key, value in request.data.items() if key in allowed_profile_fields}
        if not isinstance(patch, dict):
            return Response({"message": "Invalid profile details."}, status=status.HTTP_400_BAD_REQUEST)

        if "headline" in patch and (not isinstance(patch["headline"], str) or len(patch["headline"]) > 160):
            return Response({"message": "Headline must be under 160 characters."}, status=status.HTTP_400_BAD_REQUEST)
        if "bio" in patch and (not isinstance(patch["bio"], str) or len(patch["bio"]) > 2000):
            return Response({"message": "Bio must be under 2000 characters."}, status=status.HTTP_400_BAD_REQUEST)
        if "location" in patch and (not isinstance(patch["location"], str) or len(patch["location"]) > 120):
            return Response({"message": "Location must be under 120 characters."}, status=status.HTTP_400_BAD_REQUEST)
        if "phone" in patch and (not isinstance(patch["phone"], str) or len(patch["phone"]) > 40):
            return Response({"message": "Phone must be under 40 characters."}, status=status.HTTP_400_BAD_REQUEST)

        string_fields = ("headline", "bio", "location", "phone")
        profile_set = {key: str(patch[key]).strip() for key in string_fields if key in patch}
        for key in ("projects", "experience", "education", "externalCertifications"):
            if key in patch:
                if not isinstance(patch[key], list):
                    return Response({"message": f"{key} must be a list."}, status=status.HTTP_400_BAD_REQUEST)
                profile_set[key] = patch[key]
        for key in ("careerInterests", "socialLinks"):
            if key in patch:
                if not isinstance(patch[key], dict):
                    return Response({"message": f"{key} must be an object."}, status=status.HTTP_400_BAD_REQUEST)
                profile_set[key] = patch[key]

        full_name = request.data.get("fullName")
        account_set = {}
        if isinstance(full_name, str) and len(full_name.strip()) >= 2:
            account_set["fullName"] = full_name.strip()[:120]
        account_set.update(profile_set)

        profile_set["studentId"] = request.user.id
        now = datetime.now(timezone.utc)
        profile_set["updatedAt"] = now
        collection("student_profiles").update_one(
            {"studentId": request.user.id},
            {"$set": profile_set, "$setOnInsert": {"createdAt": now}},
            upsert=True,
        )
        if account_set:
            collection("users").update_one(
                {"_id": _object_id(request.user.id)},
                {"$set": account_set},
            )
        response = StudentProfileView.get(self, request)
        if response.status_code < 400:
            response.data["message"] = "Profile updated successfully."
        return response


class StudentProfileResumeView(StudentAPIView):
    def get(self, request):
        try:
            from student_api.resume_generation import (
                build_resume_context,
                generate_resume_pdf,
            )
        except ImportError:
            return Response(
                {"message": "Resume generation is not available."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        user = collection("users").find_one({"_id": _object_id(request.user.id)})
        if user is None:
            return Response(
                {"message": "Student account could not be found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        profile = _student_profile_document(request.user)
        platform_certificates = [
            _document(item)
            for item in collection("certificates")
            .find(_user_query(request.user))
            .sort("issuedAt", -1)
            .limit(100)
        ]

        completed_courses = []
        for item in (
            collection("enrollments")
            .find(_user_query(request.user))
            .sort("updatedAt", -1)
            .limit(200)
        ):
            enrollment = _document(item)
            if str(enrollment.get("status") or "").strip().lower() != "completed":
                continue
            course = _course_document(
                enrollment.get("courseId") or enrollment.get("course_id")
            )
            if not course:
                continue
            completed_courses.append({
                "_id": str(course["_id"]),
                "courseId": str(course["_id"]),
                "title": course.get("title") or course.get("name") or "",
                "completedAt": enrollment.get("completedAt") or enrollment.get("updatedAt"),
            })

        context = build_resume_context(
            user,
            profile,
            completed_courses=completed_courses,
            platform_certificates=platform_certificates,
        )
        pdf_bytes = generate_resume_pdf(context)
        safe_name = re.sub(r"[^a-zA-Z0-9_-]", "_", context["fullName"]).strip("_") or "Student"
        filename = f"{safe_name}_Resume.pdf"
        response = HttpResponse(pdf_bytes, content_type="application/pdf")
        response["Content-Disposition"] = f'attachment; filename="{filename}"'
        response["Cache-Control"] = "no-store"
        return response


@extend_schema(exclude=True)
class StudentProfileAvatarView(StudentAPIView):
    parser_classes = [MultiPartParser, FormParser]

    def post(self, request):
        uploaded_file = request.FILES.get("avatar")
        if uploaded_file is None:
            return Response({"message": "Choose a profile image to upload."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            metadata = upload_media(
                uploaded_file,
                "profile_image",
                owner_id=request.user.id,
            )
        except MediaValidationError as exc:
            return Response({"message": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        except (CloudinaryConfigurationError, CloudinaryStorageError) as exc:
            return Response({"message": str(exc)}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
        users = collection("users")
        try:
            previous = users.find_one({"_id": _object_id(request.user.id)})
            updated = users.update_one(
                {"_id": _object_id(request.user.id)},
                {"$set": {
                    "avatarUrl": metadata["secureUrl"],
                    "avatarPublicId": metadata["publicId"],
                    "avatarResourceType": metadata["resourceType"],
                    "avatarFormat": metadata["format"],
                    "avatarBytes": metadata["bytes"],
                    "avatarOriginalName": metadata["originalName"],
                    "avatarWidth": metadata.get("width"),
                    "avatarHeight": metadata.get("height"),
                }},
            )
        except (PyMongoError, RuntimeError):
            try:
                delete_media(metadata["publicId"], metadata["resourceType"])
            except (CloudinaryConfigurationError, CloudinaryStorageError, MediaValidationError):
                logger.warning("Unable to clean up an unlinked Cloudinary profile image.")
            raise
        cleanup_warning = False
        if not updated.matched_count:
            try:
                delete_media(metadata["publicId"], metadata["resourceType"])
            except (CloudinaryConfigurationError, CloudinaryStorageError, MediaValidationError):
                logger.warning("Unable to clean up an unlinked Cloudinary profile image.")
                cleanup_warning = True
            return Response(
                {"message": "User account not found.", "cleanupWarning": cleanup_warning},
                status=status.HTTP_404_NOT_FOUND,
            )
        previous_public_id = previous.get("avatarPublicId") if previous else None
        if previous_public_id and previous_public_id != metadata["publicId"]:
            try:
                delete_media(previous_public_id, "image")
            except (CloudinaryConfigurationError, CloudinaryStorageError, MediaValidationError):
                cleanup_warning = True
        return Response({
            "avatarUrl": metadata["secureUrl"],
            "avatarPublicId": metadata["publicId"],
            "cleanupWarning": cleanup_warning,
        })

    def delete(self, request):
        users = collection("users")
        user_id = _object_id(request.user.id)
        previous = users.find_one({"_id": user_id})
        if previous is None:
            return Response({"message": "User account not found."}, status=status.HTTP_404_NOT_FOUND)
        users.update_one(
            {"_id": user_id},
            {"$unset": {
                "avatarPublicId": "",
                "avatarResourceType": "",
                "avatarFormat": "",
                "avatarBytes": "",
                "avatarOriginalName": "",
                "avatarWidth": "",
                "avatarHeight": "",
            }, "$set": {"avatarUrl": ""}},
        )
        public_id = previous.get("avatarPublicId")
        if public_id:
            try:
                delete_media(public_id, "image")
            except (CloudinaryConfigurationError, CloudinaryStorageError, MediaValidationError):
                return Response({"avatarUrl": "", "cleanupWarning": True})
        return Response({"avatarUrl": "", "cleanupWarning": False})


class CourseLearningContentView(StudentAPIView):
    def get(self, request, course_id):
        enrollment = collection("enrollments").find_one(
            _enrollment_query(request.user, course_id=course_id)
        )
        if enrollment is None:
            return Response({"message": "Enrollment not found."}, status=status.HTTP_404_NOT_FOUND)
        course_id = _enrollment_course_id(enrollment)
        course = _course_document(course_id)
        if course is None:
            return Response({"message": "Course not found."}, status=status.HTTP_404_NOT_FOUND)
        try:
            course = _ensure_course_assignment_ids(course)
        except (PyMongoError, RuntimeError):
            logger.exception("Could not ensure saved assignment IDs for course content.")
            return Response(
                {"message": "Course assignments could not be prepared for submission. Please reload the course."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        try:
            decorated = _decorate_enrollment(request.user, enrollment)
        except (AssignmentPolicyError, PyMongoError, RuntimeError):
            logger.exception("Could not load Hustler assignment deadlines and attempt status.")
            return Response(
                {"message": "Assignment deadline and attempt data could not be loaded. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        assignment_submissions = decorated["assignmentSubmissions"]
        quiz_attempts = decorated["quizAttempts"]
        public_course = decorated["courseId"]
        return Response({
            "course": public_course,
            "enrollment": {**decorated, "courseId": public_course},
            "assignmentSubmissions": assignment_submissions,
            "quizAttempts": quiz_attempts,
        })


class StudentCourseResultsView(StudentAPIView):
    def get(self, request, course_id):
        enrollment = collection("enrollments").find_one(
            _enrollment_query(request.user, course_id=course_id)
        )
        if enrollment is None:
            return Response({"message": "Enrollment not found."}, status=status.HTTP_404_NOT_FOUND)

        course_id = _enrollment_course_id(enrollment)
        course = _course_document(
            course_id,
            projection={
                "_id": 1,
                "title": 1,
                "name": 1,
                "thumbnailUrl": 1,
                "thumbnail_url": 1,
                "assignments._id": 1,
                "assignments.id": 1,
                "assignments.title": 1,
                "assignments.points": 1,
                "assignments.maximumMarks": 1,
                "quizzes._id": 1,
                "quizzes.id": 1,
                "quizzes.title": 1,
                "quizzes.quiz._id": 1,
                "quizzes.quiz.title": 1,
                "modules._id": 1,
                "modules.title": 1,
                "modules.order": 1,
                "modules.lessons._id": 1,
                "modules.lessons.id": 1,
                "modules.lessons.title": 1,
                "modules.lessons.order": 1,
                "modules.assignments._id": 1,
                "modules.assignments.id": 1,
                "modules.assignments.title": 1,
                "modules.assignments.points": 1,
                "modules.assignments.maximumMarks": 1,
                "modules.quiz._id": 1,
                "modules.quiz.id": 1,
                "modules.quiz.title": 1,
                "modules.quiz.quiz._id": 1,
                "modules.quiz.quiz.title": 1,
                "modules.contentItems.type": 1,
                "modules.contentItems._id": 1,
                "modules.contentItems.id": 1,
                "modules.contentItems.title": 1,
                "modules.contentItems.order": 1,
                "modules.contentItems.assignment._id": 1,
                "modules.contentItems.assignment.id": 1,
                "modules.contentItems.assignment.title": 1,
                "modules.contentItems.assignment.points": 1,
                "modules.contentItems.assignment.maximumMarks": 1,
                "modules.contentItems.quiz._id": 1,
                "modules.contentItems.quiz.id": 1,
                "modules.contentItems.quiz.title": 1,
            },
        )
        if course is None:
            return Response({"message": "Course not found."}, status=status.HTTP_404_NOT_FOUND)
        try:
            course = _ensure_course_assignment_ids(course)
            assignments = _course_assignments(
                course_id,
                course,
                projection={
                    "_id": 1,
                    "id": 1,
                    "title": 1,
                    "points": 1,
                    "maximumMarks": 1,
                },
            )
            submissions = _student_submissions(
                request.user,
                course_id,
                course,
                assignments=assignments,
                projection={
                    "assignmentId": 1,
                    "assignment_id": 1,
                    "submittedAt": 1,
                    "createdAt": 1,
                    "updatedAt": 1,
                    "status": 1,
                    "gradingStatus": 1,
                    "reviewStatus": 1,
                    "academicStatus": 1,
                    "result": 1,
                    "passed": 1,
                    "reviewComment": 1,
                    "feedback": 1,
                    "reviewedAt": 1,
                    "reviewDate": 1,
                    "finalMarks": 1,
                    "marksObtained": 1,
                    "maximumMarks": 1,
                    "passingMarks": 1,
                    "passing_marks": 1,
                    "aiEvaluation.maximumMarks": 1,
                    "aiEvaluation.totalMarks": 1,
                    "humanEvaluation.maximumMarks": 1,
                    "manualEvaluation.marks": 1,
                },
            )
            quiz_attempts = _student_results_quiz_attempts(request.user, course_id)
            assignment_states = _assignment_policy_states(
                request.user,
                course_id,
                course,
                enrollment,
                assignments=assignments,
            )
        except (AssignmentPolicyError, PyMongoError, RuntimeError):
            logger.exception("Could not load student grades and results.")
            return Response(
                {"message": "Grades and results could not be loaded. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        for submission in submissions:
            assignment_id = submission.get("assignmentId") or submission.get("assignment_id")
            if assignment_id and str(assignment_id) in assignment_states:
                submission["attemptState"] = assignment_states[str(assignment_id)]

        result_course = _student_results_course(course, assignments, assignment_states)
        result_enrollment = {
            "_id": _id_value(enrollment.get("_id")),
            "courseId": result_course,
            "completedLessonIds": _id_value(enrollment.get("completedLessonIds", [])),
            "startedLessonIds": _id_value(enrollment.get("startedLessonIds", [])),
            "updatedAt": enrollment.get("updatedAt"),
        }
        return Response({
            "course": result_course,
            "enrollment": result_enrollment,
            "assignmentSubmissions": submissions,
            "quizAttempts": quiz_attempts,
        })


class StudentCertificatesView(StudentAPIView):
    def get(self, request):
        certificate_records = list(
            collection("certificates").find(_user_query(request.user)).sort(
                "issuedAt", -1
            ).limit(200)
        )
        certificates_by_course = {}
        for item in certificate_records:
            course_id = item.get("courseId") or item.get("course_id")
            if course_id:
                certificates_by_course[str(course_id)] = item

        certificates = []
        seen_course_ids = set()
        enrollments = collection("enrollments").find(_user_query(request.user)).sort(
            "createdAt", -1
        ).limit(200)
        for enrollment in enrollments:
            course_id = _enrollment_course_id(enrollment)
            if not course_id:
                continue
            course_key = str(course_id)
            course = _course_document(course_id)
            if course is None:
                continue
            lessons = _course_lessons(course)
            course_quizzes = _course_quizzes(course)
            course_assignments = _course_assignments(course_id, course)
            quiz_attempts = _student_certificate_quiz_attempts(
                request.user,
                course_id,
                course_quizzes,
            )
            submissions = _student_submissions(
                request.user,
                course_id,
                course,
                assignments=course_assignments,
            )
            try:
                progress = calculate_course_progress(
                    _course_activity_definitions(
                        course_id,
                        course,
                        assignments=course_assignments,
                    ),
                    enrollment,
                    quiz_attempts,
                    submissions,
                )
                course_progress = {
                    **progress,
                    **_persist_course_progress(
                        enrollment,
                        progress,
                        student=request.user,
                        course=course,
                        notify_completion=False,
                    ),
                }
            except (PyMongoError, RuntimeError):
                logger.exception("Could not recalculate course progress for certificates.")
                return Response(
                    {"message": "Course progress could not be loaded. Please try again."},
                    status=status.HTTP_503_SERVICE_UNAVAILABLE,
                )
            seen_course_ids.add(course_key)
            required_lessons = [
                lesson for lesson in lessons
                if lesson.get("requiredForCertificate") is not False
            ]
            completed_ids = set(map(str, enrollment.get("completedLessonIds", [])))
            pending = [
                {
                    "type": "video",
                    "id": str(lesson.get("_id")),
                    "title": lesson.get("title") or "Video lesson",
                }
                for lesson in required_lessons
                if lesson.get("_id") and str(lesson.get("_id")) not in completed_ids
            ]
            required_quizzes = [
                quiz for quiz in course_quizzes
                if quiz.get("requiredForCertificate") is not False
            ]
            passed_quiz_ids = {
                str(attempt.get("quizId") or attempt.get("quiz_id"))
                for attempt in quiz_attempts
                if attempt.get("status") == "submitted" and attempt.get("passed") is True
            }
            for quiz in required_quizzes:
                quiz_id = quiz.get("_id") or quiz.get("id")
                if not quiz_id:
                    continue
                if str(quiz_id) not in passed_quiz_ids:
                    pending.append({
                        "type": "quiz",
                        "id": str(quiz_id),
                        "title": quiz.get("title") or "Quiz",
                    })
            submissions_by_assignment = {}
            passed_assignment_ids = set()
            for submission in submissions:
                assignment_id = submission.get("assignmentId") or submission.get("assignment_id")
                if assignment_id:
                    submissions_by_assignment[str(assignment_id)] = submission
                    if assignment_submission_is_passed(submission):
                        passed_assignment_ids.add(str(assignment_id))
            required_assignments = [
                assignment for assignment in course_assignments
                if assignment.get("requiredForCertificate") is not False
            ]
            for assignment in required_assignments:
                assignment_id = assignment.get("_id") or assignment.get("id")
                if not assignment_id:
                    continue
                submission = submissions_by_assignment.get(str(assignment_id))
                submission_status = str((submission or {}).get("status", "")).lower()
                if str(assignment_id) not in passed_assignment_ids:
                    review_status = str((submission or {}).get("reviewStatus", "")).lower()
                    academic_status = str((submission or {}).get("academicStatus", "")).lower()
                    pending.append({
                        "type": "assignment",
                        "id": str(assignment_id),
                        "title": assignment.get("title") or "Assignment",
                        "status": (
                            "resubmit"
                            if submission_status in {"returned", "resubmit", "rejected", "failed"}
                            or review_status == "rejected"
                            or academic_status == "failed"
                            else "awaiting-review"
                            if submission_status in {"submitted", "pending"}
                            or review_status in {"pending", "submitted"}
                            else "not-submitted"
                        ),
                    })

            raw_certificate = certificates_by_course.get(course_key)
            if (
                raw_certificate is None
                and not pending
                and (required_lessons or required_quizzes or required_assignments)
                and course.get("generateCertificate") is not False
            ):
                try:
                    template = collection("certificate_templates").find_one({"_id": "active"})
                    completed_at = (
                        enrollment.get("completedAt")
                        or enrollment.get("updatedAt")
                        or datetime.now(timezone.utc)
                    )
                    raw_certificate = issue_course_completion_certificate(
                        collection("certificates"),
                        user_id=request.user.id,
                        student_name=request.user.name or "Student",
                        course_id=course_id,
                        course_name=course.get("title") or course.get("name") or "Course",
                        template=template,
                        completed_at=completed_at,
                    )
                except PyMongoError:
                    logger.exception("Could not issue a completed course certificate.")
                    return Response(
                        {"message": "A course completion certificate could not be generated right now."},
                        status=status.HTTP_503_SERVICE_UNAVAILABLE,
                    )
                certificates_by_course[course_key] = raw_certificate
            if (
                str(enrollment.get("status") or "").strip().lower() != "completed"
                and course_progress["status"] == "completed"
            ):
                _send_course_completion_email(
                    request.user,
                    course,
                    {
                        **enrollment,
                        "completedAt": course_progress.get("completedAt"),
                    },
                    course_progress.get("completedAt"),
                )
            certificate = _document(raw_certificate)
            if certificate is not None:
                certificate.setdefault(
                    "certificateId",
                    certificate.get("certificate_id") or certificate.get("_id"),
                )
                certificate.setdefault("courseName", course.get("title") or course.get("name") or "Course")
                certificate.setdefault("completedAt", certificate.get("issuedAt") or certificate.get("issued_at"))
                certificate.pop("templateSnapshot", None)
                certificate.pop("renderVersion", None)
                if _is_hustler_user(request.user):
                    _create_notification_best_effort(
                        recipient_id=request.user.id,
                        event_key=f"certificate-available:{request.user.id}:{course_key}",
                        notification_type="certificate_available",
                        title="Your certificate is ready",
                        message=f"Your certificate for {certificate.get('courseName') or 'the completed course'} is available to view and download.",
                        link="/student/certificates",
                        metadata={
                            "courseId": course_key,
                            "certificateId": str(certificate.get("certificateId")),
                        },
                    )
            certificates.append({
                "courseId": course_key,
                "courseName": course.get("title") or course.get("name") or "Course",
                "thumbnailUrl": course.get("thumbnailUrl") or course.get("thumbnail_url"),
                "progress": {"percentage": course_progress["percentage"]},
                "pendingRequirements": pending,
                "certificate": certificate,
            })

        for course_key, item in certificates_by_course.items():
            if course_key in seen_course_ids:
                continue
            certificate = _document(item)
            certificate_id = certificate.get("certificateId") or certificate.get("certificate_id") or certificate.get("_id")
            course = _course_document(course_key)
            course_name = (
                certificate.get("courseName")
                or certificate.get("courseTitle")
                or (course.get("title") or course.get("name") if course else None)
                or "Course"
            )
            certificate.setdefault("certificateId", certificate_id)
            certificate.setdefault("courseName", course_name)
            certificate.setdefault("completedAt", certificate.get("issuedAt") or certificate.get("issued_at"))
            certificates.append({
                "courseId": course_key,
                "courseName": course_name,
                "thumbnailUrl": course.get("thumbnailUrl") if course else None,
                "progress": {"percentage": 100},
                "pendingRequirements": [],
                "certificate": certificate,
            })
        return Response({"certificates": certificates})

    def head(self, request):
        return Response(status=status.HTTP_200_OK)


class StudentCertificatePdfView(StudentAPIView):
    def get(self, request, certificate_id):
        object_id = _object_id(certificate_id)
        query = _combine(
            _user_query(request.user),
            {"$or": [
                {"_id": certificate_id},
                {"certificateId": certificate_id},
                {"certificate_id": certificate_id},
                *([{"_id": object_id}] if object_id else []),
            ]},
        )
        certificate = collection("certificates").find_one(query)
        if not certificate:
            return Response({"message": "Certificate not found."}, status=status.HTTP_404_NOT_FOUND)
        media_url = certificate.get("secureUrl") or certificate.get("fileUrl") or certificate.get("file_url")
        if media_url:
            if not is_cloudinary_delivery_url(media_url):
                return Response({"message": "Certificate PDF is unavailable."}, status=status.HTTP_404_NOT_FOUND)
            return HttpResponseRedirect(media_url)
        file_id = certificate.get("fileId") or certificate.get("file_id")
        if file_id:
            gridfs_id = _object_id(file_id)
            if gridfs_id is not None:
                try:
                    stream = GridFSBucket(get_database()).open_download_stream(gridfs_id)
                except NoFile:
                    return Response({"message": "Certificate PDF is unavailable."}, status=status.HTTP_404_NOT_FOUND)
                return FileResponse(
                    stream,
                    as_attachment=request.query_params.get("download") == "true",
                    filename=f"certificate-{certificate.get('certificateId') or certificate_id}.pdf",
                    content_type="application/pdf",
                )
        if certificate.get("renderVersion") == 1:
            try:
                pdf_bytes = render_certificate_pdf(certificate)
            except CertificateRenderError as exc:
                logger.exception("Could not render a student course completion certificate.")
                return Response(
                    {"message": str(exc)},
                    status=status.HTTP_503_SERVICE_UNAVAILABLE,
                )
            filename_id = re.sub(
                r"[^A-Za-z0-9_-]",
                "",
                str(certificate.get("certificateId") or certificate_id),
            )
            response = HttpResponse(pdf_bytes, content_type="application/pdf")
            disposition = "attachment" if request.query_params.get("download") == "true" else "inline"
            response["Content-Disposition"] = f'{disposition}; filename="certificate-{filename_id}.pdf"'
            return response
        return Response({"message": "Certificate PDF is unavailable."}, status=status.HTTP_404_NOT_FOUND)


class NotificationsAPIView(APIView):
    permission_classes = [IsAuthenticated]

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        if request.user.role not in {"student", "main_admin"}:
            self.permission_denied(
                request,
                message="Student or main administrator access is required.",
            )


def _student_notification_query(user):
    user_id = getattr(user, "id", user)
    values = [str(user_id)]
    object_id = _object_id(user_id)
    if object_id is not None:
        values.append(object_id)
    recipient_fields = ("recipientId", "studentId", "student_id", "userId", "user_id")
    return _combine(
        {
            "$or": [
                {"recipientRole": "student"},
                {"recipientRole": {"$exists": False}},
            ]
        },
        {
            "$or": [
                {field: value}
                for field in recipient_fields
                for value in values
            ]
        },
        {"deletedAt": None},
    )


def _unread_student_notification_query():
    return _combine(
        {"isRead": {"$ne": True}},
        {"readAt": None},
    )


def _create_notification_best_effort(**notification):
    try:
        return create_student_notification(**notification)
    except (PyMongoError, RuntimeError):
        logger.exception(
            "Could not save a Hustler notification.",
            extra={"notification_type": notification.get("notification_type")},
        )
        return None


def _assignment_due_date(assignment, enrollment):
    for key in ("dueDate", "due_at", "deadlineAt", "deadline_at"):
        value = assignment.get(key)
        if value is not None:
            parsed = _coerce_datetime(value)
            if parsed != datetime.min.replace(tzinfo=timezone.utc):
                return parsed
    try:
        return enrollment_started_at(enrollment) + timedelta(days=ASSIGNMENT_DEADLINE_DAYS)
    except AssignmentPolicyError:
        return None


def _create_daily_student_reminders(user):
    if not _is_hustler_user(user):
        return

    now = datetime.now(timezone.utc)
    reminder_date = now.date().isoformat()
    enrollments = collection("enrollments").find(_user_query(user)).sort(
        "createdAt", -1
    ).limit(500)
    for enrollment in enrollments:
        course_id = _enrollment_course_id(enrollment)
        course = _course_document(course_id) if course_id else None
        if course is None:
            continue

        lessons = _course_lessons(course)
        quizzes = _course_quizzes(course)
        assignments = _course_assignments(course_id, course)
        completed_lesson_ids = {
            str(value) for value in enrollment.get("completedLessonIds", [])
        }
        pending_lessons = [
            lesson for lesson in lessons
            if lesson.get("_id") and str(lesson["_id"]) not in completed_lesson_ids
        ]
        quiz_attempts = _student_quiz_attempts(user, course_id)
        passed_quiz_ids = {
            str(attempt.get("quizId") or attempt.get("quiz_id"))
            for attempt in quiz_attempts
            if attempt.get("passed") is True
            and attempt.get("status") in {"submitted", "completed"}
        }
        pending_quizzes = [
            quiz for quiz in quizzes
            if (quiz.get("_id") or quiz.get("id"))
            and str(quiz.get("_id") or quiz.get("id")) not in passed_quiz_ids
        ]
        submissions = _student_submissions(user, course_id, course)
        submissions_by_assignment = {}
        passed_assignment_ids = set()
        for submission in submissions:
            assignment_id = submission.get("assignmentId") or submission.get("assignment_id")
            if not assignment_id:
                continue
            submissions_by_assignment.setdefault(str(assignment_id), []).append(submission)
            if assignment_submission_is_passed(submission):
                passed_assignment_ids.add(str(assignment_id))

        pending_assignments = [
            assignment for assignment in assignments
            if (assignment.get("_id") or assignment.get("id"))
            and str(assignment.get("_id") or assignment.get("id")) not in passed_assignment_ids
        ]
        if not pending_lessons and not pending_quizzes and not pending_assignments:
            continue

        assignments_to_submit = []
        assignments_awaiting_review = []
        assignments_to_resubmit = []
        due_candidates = []
        for assignment in pending_assignments:
            assignment_id = str(assignment.get("_id") or assignment.get("id"))
            assignment_submissions = submissions_by_assignment.get(assignment_id, [])
            latest = max(
                assignment_submissions,
                key=lambda item: _coerce_datetime(
                    item.get("submittedAt") or item.get("createdAt") or item.get("created_at")
                ),
                default=None,
            )
            if latest is None:
                assignments_to_submit.append(assignment)
            elif (
                str(latest.get("reviewStatus") or "").lower() in {"", "pending", "submitted"}
                and str(latest.get("status") or "").lower() in {"submitted", "pending"}
            ):
                assignments_awaiting_review.append(assignment)
            else:
                assignments_to_resubmit.append(assignment)

            deadline = _assignment_due_date(assignment, enrollment)
            waiting_for_review = (
                latest is not None
                and str(latest.get("reviewStatus") or "").lower() in {"", "pending", "submitted"}
                and str(latest.get("status") or "").lower() in {"submitted", "pending"}
            )
            if deadline is not None and not waiting_for_review:
                due_candidates.append((deadline, assignment, latest))

        pending_parts = []
        if pending_lessons:
            pending_parts.append(
                f"{len(pending_lessons)} {'lesson' if len(pending_lessons) == 1 else 'lessons'}"
            )
        if pending_quizzes:
            pending_parts.append(
                f"{len(pending_quizzes)} {'quiz' if len(pending_quizzes) == 1 else 'quizzes'}"
            )
        if assignments_to_submit:
            pending_parts.append(
                f"{len(assignments_to_submit)} {'assignment' if len(assignments_to_submit) == 1 else 'assignments'} to submit"
            )
        if assignments_to_resubmit:
            pending_parts.append(
                f"{len(assignments_to_resubmit)} {'assignment' if len(assignments_to_resubmit) == 1 else 'assignments'} to resubmit"
            )
        if assignments_awaiting_review:
            pending_parts.append(
                f"{len(assignments_awaiting_review)} {'assignment' if len(assignments_awaiting_review) == 1 else 'assignments'} awaiting Admin review"
            )

        course_title = course.get("title") or course.get("name") or "your course"
        due_message = ""
        if due_candidates:
            nearest_due, nearest_assignment, _latest = min(
                due_candidates, key=lambda item: item[0]
            )
            due_label = "Overdue" if nearest_due < now else "Next due"
            formatted_due = nearest_due.strftime("%b %d").replace(" 0", " ")
            due_message = (
                f"{due_label}: {nearest_assignment.get('title') or 'Assignment'} · "
                f"{formatted_due}."
            )
            if nearest_due <= now + timedelta(hours=24) and nearest_due > now:
                create_student_notification(
                    recipient_id=user.id,
                    event_key=(
                        f"assignment-due:{user.id}:{enrollment.get('_id')}:"
                        f"{nearest_assignment.get('_id') or nearest_assignment.get('id')}:"
                        f"{nearest_due.isoformat()}"
                    ),
                    notification_type="assignment_due",
                    title="Assignment deadline approaching",
                    message=(
                        f"{nearest_assignment.get('title') or 'Your assignment'} in {course_title} "
                        f"is due by {nearest_due.strftime('%b %d, %H:%M UTC').replace(' 0', ' ')}."
                    ),
                    link="/student/assignments",
                    metadata={
                        "courseId": str(course_id),
                        "enrollmentId": str(enrollment.get("_id")),
                        "assignmentId": str(nearest_assignment.get("_id") or nearest_assignment.get("id")),
                        "dueAt": nearest_due.isoformat(),
                    },
                )

        create_student_notification(
            recipient_id=user.id,
            event_key=f"course-incomplete:{user.id}:{enrollment.get('_id')}:{reminder_date}",
            notification_type="course_incomplete",
            title=f"Continue {course_title}"[:160],
            message=(
                f"{course_title} · Still pending: {', '.join(pending_parts)}."
                f"{f' {due_message}' if due_message else ''}"
            )[:1200],
            link=f"/student/course/{course_id}/learn",
            metadata={
                "courseId": str(course_id),
                "enrollmentId": str(enrollment.get("_id")),
                "reminderDate": reminder_date,
                "pendingLessons": len(pending_lessons),
                "pendingQuizzes": len(pending_quizzes),
                "pendingAssignments": len(pending_assignments),
            },
        )


class StudentNotificationsView(NotificationsAPIView):
    def get(self, request):
        notifications_collection = collection("notifications")
        try:
            if request.user.role == "student":
                _create_daily_student_reminders(request.user)
                query = _student_notification_query(request.user)
                records = list(
                    notifications_collection.find(query).sort("createdAt", -1).limit(100)
                )
                unread_count = notifications_collection.count_documents(
                    _combine(query, _unread_student_notification_query())
                )
                if not isinstance(unread_count, int):
                    unread_count = sum(
                        1
                        for item in records
                        if item.get("isRead") is not True and not item.get("readAt")
                    )
            else:
                records = list(
                    notifications_collection.find(_admin_notification_query(request.user)).sort(
                        [("createdAt", -1), ("created_at", -1)]
                    )
                )
                unread_count = sum(
                    1
                    for item in records
                    if item.get("isRead") is not True and not item.get("readAt")
                )
        except (AssignmentPolicyError, PyMongoError, RuntimeError):
            logger.exception("Could not load Hustler notifications.")
            return Response(
                {"message": "Notifications could not be loaded. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        notifications = []
        for record in records:
            item = _document(record)
            if request.user.role == "student":
                item["isRead"] = item.get("isRead") is True or bool(item.get("readAt"))
                item["readAt"] = item.get("readAt") or None
            else:
                item["isRead"] = item.get("isRead") is True or bool(item.get("readAt"))
                item["readAt"] = item.get("readAt") or None
            item.setdefault("createdAt", item.get("created_at"))
            notifications.append(item)
        return Response({"notifications": notifications, "unreadCount": unread_count})


class StudentNotificationActionView(NotificationsAPIView):
    def patch(self, request, notification_id=None):
        now = datetime.now(timezone.utc)
        query = (
            _student_notification_query(request.user)
            if request.user.role == "student"
            else _admin_notification_query(request.user)
        )
        if notification_id == "read-all":
            update_query = (
                _combine(query, _unread_student_notification_query())
            )
            collection("notifications").update_many(
                update_query,
                {"$set": {"isRead": True, "readAt": now}},
            )
            return Response({"updated": True, "readAt": now})
        object_id = _object_id(notification_id)
        if object_id is None:
            return Response({"message": "Notification not found."}, status=status.HTTP_404_NOT_FOUND)
        record = collection("notifications").find_one_and_update(
            _combine(query, {"_id": object_id}),
            {"$set": {"isRead": True, "readAt": now}},
            return_document=ReturnDocument.AFTER,
        )
        if record is None:
            return Response({"message": "Notification not found."}, status=status.HTTP_404_NOT_FOUND)
        return Response({"updated": True, "readAt": now})

    def delete(self, request, notification_id):
        object_id = _object_id(notification_id)
        if object_id is None:
            return Response({"message": "Notification not found."}, status=status.HTTP_404_NOT_FOUND)
        notifications = collection("notifications")
        if request.user.role == "student":
            deleted = notifications.find_one_and_update(
                _combine(_student_notification_query(request.user), {"_id": object_id}),
                {"$set": {"deletedAt": datetime.now(timezone.utc)}},
                return_document=ReturnDocument.AFTER,
            )
            if deleted is None:
                return Response({"message": "Notification not found."}, status=status.HTTP_404_NOT_FOUND)
        else:
            result = notifications.delete_one(
                _combine(_user_query(request.user), {"_id": object_id})
            )
            if not result.deleted_count:
                return Response({"message": "Notification not found."}, status=status.HTTP_404_NOT_FOUND)
        return Response({"deleted": True})


class StudentReferralsView(StudentAPIView):
    def get(self, request):
        records = list(
            collection("referral_codes").find(_user_query(request.user)).sort(
                "createdAt", -1
            ).limit(100)
        )
        codes = []
        for record in records:
            item = _document(record)
            item.setdefault("createdAt", item.get("created_at"))
            item.setdefault("expiresAt", item.get("expires_at"))
            item.setdefault("status", "active")
            codes.append(item)
        now = datetime.now(timezone.utc)
        active = [item for item in codes if item["status"] == "active" and item.get("expiresAt")]
        expired_count = sum(
            1 for item in codes
            if item.get("expiresAt") and _coerce_datetime(item["expiresAt"]) <= now
        )
        referrals = list(
            collection("referrals").find(_user_query(request.user)).limit(500)
        )
        return Response({
            "codes": codes,
            "stats": {
                "totalGenerated": len(codes),
                "totalLimit": 20,
                "remaining": max(0, 20 - len(codes)),
                "successfullyUsed": sum(1 for item in referrals if item.get("status") == "completed"),
                "pendingReferrals": sum(1 for item in referrals if item.get("status") != "completed"),
                "activeCodes": sum(
                    1 for item in active
                    if _coerce_datetime(item["expiresAt"]) > now
                ),
                "expiredCodes": expired_count,
            },
        })

    def post(self, request):
        raw_request_id = request.data.get("requestId")
        if not isinstance(raw_request_id, str):
            return Response({"message": "A valid referral request ID is required."}, status=status.HTTP_400_BAD_REQUEST)
        request_id = raw_request_id.strip()
        if not request_id or len(request_id) > 128:
            return Response({"message": "A valid referral request ID is required."}, status=status.HTTP_400_BAD_REQUEST)
        codes = collection("referral_codes")
        try:
            codes.create_index(
                "code",
                unique=True,
                name="referral_codes_code_unique",
                partialFilterExpression={"code": {"$type": "string"}},
            )
        except PyMongoError:
            logger.exception("Unable to ensure referral code uniqueness.")
            return Response(
                {"message": "Referral codes are temporarily unavailable."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        request_query = _combine(_user_query(request.user), {"requestId": request_id})
        existing = codes.find_one(request_query)
        if existing:
            return Response({"code": _document(existing)})
        now = datetime.now(timezone.utc)
        midnight = datetime.combine(now.date(), time.min, tzinfo=timezone.utc)
        today_count = codes.count_documents(_combine(
            _user_query(request.user),
            {"createdAt": {"$gte": midnight, "$lt": midnight + timedelta(days=1)}},
        ))
        total_count = codes.count_documents(_user_query(request.user))
        if today_count >= REFERRAL_CODE_DAILY_LIMIT or total_count >= REFERRAL_CODE_TOTAL_LIMIT:
            return Response(
                {"message": "Referral code generation limit reached."},
                status=status.HTTP_429_TOO_MANY_REQUESTS,
            )
        for _ in range(REFERRAL_CODE_GENERATION_ATTEMPTS):
            code = "".join(
                secrets.choice(REFERRAL_CODE_ALPHABET)
                for _ in range(REFERRAL_CODE_LENGTH)
            )
            document = {
                "studentId": request.user.id,
                "code": code,
                "requestId": request_id,
                "status": "active",
                "createdAt": now,
                "expiresAt": now + timedelta(days=REFERRAL_CODE_EXPIRY_DAYS),
                "uses": 0,
            }
            try:
                result = codes.insert_one(document)
            except DuplicateKeyError:
                existing = codes.find_one(request_query)
                if existing:
                    return Response({"code": _document(existing)})
                if codes.find_one({"code": code}) is None:
                    logger.exception("Referral code insert failed with an unexpected duplicate key.")
                    return Response(
                        {"message": "A referral code could not be generated. Please try again."},
                        status=status.HTTP_503_SERVICE_UNAVAILABLE,
                    )
                continue
            except PyMongoError:
                logger.exception("Unable to save a generated referral code.")
                return Response(
                    {"message": "Referral codes are temporarily unavailable."},
                    status=status.HTTP_503_SERVICE_UNAVAILABLE,
                )
            document["_id"] = result.inserted_id
            return Response({"code": _document(document)}, status=status.HTTP_201_CREATED)
        return Response(
            {"message": "A unique referral code could not be generated. Please try again."},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )


def _coerce_datetime(value):
    if isinstance(value, datetime):
        return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        return parsed.replace(tzinfo=timezone.utc) if parsed.tzinfo is None else parsed
    except (TypeError, ValueError):
        return datetime.min.replace(tzinfo=timezone.utc)


def _find_assignment(course_id, assignment_id, course=None):
    for assignment in _course_assignments(course_id, course):
        if str(assignment.get("_id") or assignment.get("id")) == str(assignment_id):
            return assignment
    object_id = _object_id(assignment_id)
    query = _combine(
        _course_query(course_id),
        {"$or": [{"_id": object_id}, {"_id": assignment_id}]} if object_id else {"_id": assignment_id},
    )
    return collection("assignments").find_one(query)


def _cleanup_unlinked_assignment_upload(metadata):
    try:
        delete_media(metadata["publicId"], metadata["resourceType"])
    except (CloudinaryConfigurationError, CloudinaryStorageError, MediaValidationError):
        logger.warning("Unable to clean up an unlinked Cloudinary assignment file.", exc_info=True)


def _assignment_submission_block(state_data):
    if state_data["hasPassed"]:
        return "This assignment has already been passed. Further submissions are disabled.", status.HTTP_409_CONFLICT
    if state_data["hasPendingGrading"]:
        return "Your previous submission is waiting for Admin review.", status.HTTP_409_CONFLICT
    if state_data["isLocked"]:
        return "All 3 attempts were failed. You can submit again after the 24-hour waiting period.", status.HTTP_429_TOO_MANY_REQUESTS
    if state_data["deadlineExpired"]:
        return "The 15-day assignment deadline has passed. New submissions are closed.", status.HTTP_410_GONE
    if state_data["remainingAttempts"] <= 0:
        return "All 3 attempts have been used. Wait for the 24-hour reset before submitting again.", status.HTTP_429_TOO_MANY_REQUESTS
    return None, None


class StudentAssignmentSubmissionView(StudentAPIView):
    parser_classes = [MultiPartParser, FormParser, JSONParser]

    def post(self, request, course_id, assignment_id):
        course = _course_document(course_id)
        assignment = _find_assignment(course_id, assignment_id, course)
        if course is None or assignment is None:
            return Response({"message": "Assignment not found."}, status=status.HTTP_404_NOT_FOUND)
        enrollment = collection("enrollments").find_one(
            _enrollment_query(request.user, course_id=course_id)
        )
        if enrollment is None:
            return Response({"message": "Enrollment not found."}, status=status.HTTP_404_NOT_FOUND)
        uploaded_file = request.FILES.get("file")
        if uploaded_file is None:
            return Response({"message": "Choose a file to submit."}, status=status.HTTP_400_BAD_REQUEST)
        request_id = request.data.get("submissionRequestId")
        submission_id = _object_id(request_id) if request_id else None
        if request_id and submission_id is None:
            return Response(
                {"message": "The assignment submission request ID is invalid."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        try:
            course_progress = refresh_course_progress(
                request.user.id,
                enrollment,
                course,
                student=request.user,
            )
        except (PyMongoError, RuntimeError):
            logger.exception("Could not verify course progress before an assignment submission.")
            return Response(
                {"message": "Course progress could not be verified. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        is_hustler = _is_hustler_user(request.user)
        if is_hustler:
            submission_id = submission_id or ObjectId()
            existing_query = _combine(
                _user_query(request.user),
                {"_id": {"$in": [str(submission_id), submission_id]}},
                _course_query(course_id),
                {"$or": [
                    {"assignmentId": str(assignment_id)},
                    {"assignment_id": str(assignment_id)},
                ]},
            )
            for name in ("submissions", "assignment_submissions"):
                existing = collection(name).find_one(existing_query)
                if existing is not None:
                    _create_notification_best_effort(
                        recipient_id=request.user.id,
                        event_key=f"assignment-submitted:{request.user.id}:{existing.get('_id')}",
                        notification_type="assignment_submitted",
                        title="Assignment submitted",
                        message=f"{assignment.get('title') or 'Your assignment'} was submitted and is waiting for Admin review.",
                        link="/student/assignments",
                        metadata={
                            "courseId": str(course_id),
                            "assignmentId": str(assignment_id),
                            "submissionId": str(existing.get("_id")),
                        },
                    )
                    return Response({
                        "submission": _document(existing),
                        "courseProgress": course_progress["percentage"],
                    })

        now = datetime.now(timezone.utc)
        policy_collection = None
        policy = None
        attempt_state = None
        if is_hustler:
            try:
                policy_collection = collection("assignment_attempt_policies")
                submission_collections = [
                    collection("submissions"),
                    collection("assignment_submissions"),
                ]
                policy = get_assignment_policy(
                    policy_collection,
                    submission_collections,
                    request.user.id,
                    course_id,
                    assignment_id,
                    enrollment,
                    now=now,
                )
                attempt_state = assignment_policy_status(policy, now=now)
                blocked_message, blocked_status = _assignment_submission_block(attempt_state)
                if blocked_message:
                    return Response(
                        {"message": blocked_message, "attemptState": attempt_state},
                        status=blocked_status,
                    )
                reserved_policy = policy_collection.find_one_and_update(
                    {
                        "_id": policy["_id"],
                        "activeSubmissionId": None,
                        "hasPassed": {"$ne": True},
                        "attemptsUsed": {"$lt": 3},
                        "deadlineAt": {"$gt": now},
                        "$or": [
                            {"lockoutUntil": None},
                            {"lockoutUntil": {"$lte": now}},
                        ],
                    },
                    {"$set": {
                        "activeSubmissionId": str(submission_id),
                        "updatedAt": now,
                    }},
                    return_document=ReturnDocument.AFTER,
                )
                if reserved_policy is None:
                    policy = policy_collection.find_one({"_id": policy["_id"]}) or policy
                    attempt_state = assignment_policy_status(policy, now=now)
                    blocked_message, blocked_status = _assignment_submission_block(attempt_state)
                    return Response(
                        {
                            "message": blocked_message or "Another submission is already being processed. Refresh and try again.",
                            "attemptState": attempt_state,
                        },
                        status=blocked_status or status.HTTP_409_CONFLICT,
                    )
                policy = reserved_policy
                attempt_state = assignment_policy_status(policy, now=now)
            except AssignmentPolicyError as exc:
                return Response({"message": str(exc)}, status=status.HTTP_409_CONFLICT)
            except (PyMongoError, RuntimeError):
                logger.exception("Could not reserve a Hustler assignment attempt.")
                return Response(
                    {"message": "Assignment attempt status could not be verified. Please try again."},
                    status=status.HTTP_503_SERVICE_UNAVAILABLE,
                )

        def release_reservation():
            if policy_collection is not None and policy is not None:
                try:
                    result = policy_collection.update_one(
                        {
                            "_id": policy["_id"],
                            "activeSubmissionId": str(submission_id),
                        },
                        {"$set": {"activeSubmissionId": None, "updatedAt": now}},
                    )
                except PyMongoError:
                    logger.exception("Could not release a failed assignment submission reservation.")
                    return False
                return result.modified_count == 1
            return True

        try:
            metadata = upload_media(
                uploaded_file,
                "assignment_submission",
                owner_id=request.user.id,
                course_id=course_id,
            )
        except MediaValidationError as exc:
            if not release_reservation():
                return Response(
                    {"message": "The file was rejected and the attempt reservation could not be released. Contact support before retrying."},
                    status=status.HTTP_503_SERVICE_UNAVAILABLE,
                )
            return Response({"message": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        except (CloudinaryConfigurationError, CloudinaryStorageError) as exc:
            if not release_reservation():
                return Response(
                    {"message": "The upload failed and the attempt reservation could not be released. Contact support before retrying."},
                    status=status.HTTP_503_SERVICE_UNAVAILABLE,
                )
            return Response({"message": str(exc)}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
        submission = {
            "student_id": request.user.id,
            "studentId": request.user.id,
            "courseId": str(course_id),
            "assignment_id": str(assignment_id),
            "assignmentId": str(assignment_id),
            "fileUrl": metadata["secureUrl"],
            "filePublicId": metadata["publicId"],
            "fileResourceType": metadata["resourceType"],
            "fileFormat": metadata["format"],
            "fileName": metadata["originalName"],
            "fileType": uploaded_file.content_type or "application/octet-stream",
            "fileSize": metadata["bytes"],
            "status": "submitted",
            "submittedAt": now,
            "created_at": now,
            "createdAt": now,
        }
        if submission_id is not None:
            submission["_id"] = submission_id
        if is_hustler and policy is not None:
            submission.update({
                "reviewStatus": "pending",
                "attemptNumber": int(policy.get("attemptsUsed") or 0) + 1,
                "attemptCycle": int(policy.get("cycleNumber") or 1),
                "enrollmentAt": policy["enrollmentAt"],
                "deadlineAt": policy["deadlineAt"],
                "attemptState": attempt_state,
            })
        try:
            result = collection("submissions").insert_one(submission)
        except DuplicateKeyError:
            existing_query = _combine(
                _user_query(request.user),
                {"_id": submission_id},
                {"courseId": str(course_id)},
                {"$or": [
                    {"assignmentId": str(assignment_id)},
                    {"assignment_id": str(assignment_id)},
                ]},
            )
            existing = (
                collection("submissions").find_one(existing_query)
                if submission_id is not None
                else None
            )
            if existing is not None:
                if existing.get("filePublicId") != metadata["publicId"]:
                    _cleanup_unlinked_assignment_upload(metadata)
                if is_hustler:
                    _create_notification_best_effort(
                        recipient_id=request.user.id,
                        event_key=f"assignment-submitted:{request.user.id}:{existing.get('_id')}",
                        notification_type="assignment_submitted",
                        title="Assignment submitted",
                        message=f"{assignment.get('title') or 'Your assignment'} was submitted and is waiting for Admin review.",
                        link="/student/assignments",
                        metadata={
                            "courseId": str(course_id),
                            "assignmentId": str(assignment_id),
                            "submissionId": str(existing.get("_id")),
                        },
                    )
                return Response({"submission": _document(existing)})
            if not release_reservation():
                _cleanup_unlinked_assignment_upload(metadata)
                return Response(
                    {"message": "The submission could not be saved and the attempt reservation could not be released. Contact support before retrying."},
                    status=status.HTTP_503_SERVICE_UNAVAILABLE,
                )
            _cleanup_unlinked_assignment_upload(metadata)
            return Response(
                {"message": "This submission request conflicts with an existing submission."},
                status=status.HTTP_409_CONFLICT,
            )
        except (PyMongoError, RuntimeError):
            release_reservation()
            _cleanup_unlinked_assignment_upload(metadata)
            logger.exception("Could not save an assignment submission.")
            return Response(
                {"message": "The uploaded file could not be saved as an assignment submission. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        submission["_id"] = submission.get("_id") or result.inserted_id
        if is_hustler:
            _create_notification_best_effort(
                recipient_id=request.user.id,
                event_key=f"assignment-submitted:{request.user.id}:{submission['_id']}",
                notification_type="assignment_submitted",
                title="Assignment submitted",
                message=f"{assignment.get('title') or 'Your assignment'} was submitted and is waiting for Admin review.",
                link="/student/assignments",
                metadata={
                    "courseId": str(course_id),
                    "assignmentId": str(assignment_id),
                    "submissionId": str(submission["_id"]),
                },
            )
        return Response(
            {
                "submission": _document(submission),
                "courseProgress": course_progress["percentage"],
            },
            status=status.HTTP_201_CREATED,
        )

    def get(self, request, course_id, assignment_id):
        course = _course_document(course_id)
        assignment = _find_assignment(course_id, assignment_id, course)
        if course is None or assignment is None:
            return Response({"message": "Assignment not found."}, status=status.HTTP_404_NOT_FOUND)
        return Response({"message": "Assignment submissions are available through course content."}, status=status.HTTP_405_METHOD_NOT_ALLOWED)


class StudentAssignmentSubmissionActionView(StudentAPIView):
    parser_classes = [JSONParser]

    def post(self, request, submission_id):
        return Response(
            {"message": "AI re-evaluation requests are disabled. Assignment submissions are reviewed manually by an Admin."},
            status=status.HTTP_410_GONE,
        )


class StudentAssignmentDownloadView(StudentAPIView):
    def get(self, request, submission_id):
        object_id = _object_id(submission_id)
        submission = collection("submissions").find_one(
            _combine(_user_query(request.user), {"_id": object_id})
        ) if object_id else None
        if submission and submission.get("fileUrl"):
            if not is_cloudinary_delivery_url(submission["fileUrl"]):
                return Response({"message": "Assignment file not found."}, status=status.HTTP_404_NOT_FOUND)
            return HttpResponseRedirect(submission["fileUrl"])
        file_id = _object_id(submission.get("fileId")) if submission else None
        if file_id is None:
            return Response({"message": "Assignment file not found."}, status=status.HTTP_404_NOT_FOUND)
        try:
            stream = GridFSBucket(get_database()).open_download_stream(file_id)
        except NoFile:
            return Response({"message": "Assignment file not found."}, status=status.HTTP_404_NOT_FOUND)
        return FileResponse(
            stream,
            as_attachment=True,
            filename=Path(submission.get("fileName") or "submission").name,
            content_type=submission.get("fileType") or "application/octet-stream",
        )


def _find_quiz(course, quiz_id):
    quiz = next(
        (
            quiz for quiz in _course_quizzes(course)
            if str(quiz.get("_id") or quiz.get("id")) == str(quiz_id)
        ),
        None,
    )
    if quiz is not None:
        quiz["timeLimitMinutes"] = normalize_quiz_duration_minutes(
            quiz.get("timeLimitMinutes")
        )
    return quiz


def _quiz_max_attempts(quiz):
    value = quiz.get("maxAttempts")
    if isinstance(value, bool):
        return QUIZ_MAX_COMPLETED_ATTEMPTS
    try:
        numeric_value = float(value)
    except (TypeError, ValueError):
        return QUIZ_MAX_COMPLETED_ATTEMPTS
    if not math.isfinite(numeric_value) or not numeric_value.is_integer():
        return QUIZ_MAX_COMPLETED_ATTEMPTS
    if not 1 <= numeric_value <= 20:
        return QUIZ_MAX_COMPLETED_ATTEMPTS
    return int(numeric_value)


def _quiz_duration_seconds(quiz):
    return normalize_quiz_duration_minutes(
        quiz.get("timeLimitMinutes")
    ) * 60


def _attempt_duration_seconds(attempt, quiz):
    duration_seconds = attempt.get("durationSeconds")
    if (
        isinstance(duration_seconds, int)
        and not isinstance(duration_seconds, bool)
        and 60 <= duration_seconds <= 600 * 60
    ):
        return duration_seconds
    attempt_minutes = attempt.get("timeLimitMinutes")
    return normalize_quiz_duration_minutes(
        attempt_minutes if attempt_minutes is not None else quiz.get("timeLimitMinutes")
    ) * 60


def _quiz_attempt_deadline(attempt, quiz):
    saved_deadline = attempt.get("deadlineAt")
    if saved_deadline is not None:
        parsed_deadline = _coerce_datetime(saved_deadline)
        if parsed_deadline != datetime.min.replace(tzinfo=timezone.utc):
            return parsed_deadline
    started_at = _coerce_datetime(attempt.get("startedAt") or attempt.get("createdAt"))
    if started_at == datetime.min.replace(tzinfo=timezone.utc):
        return started_at
    return started_at + timedelta(seconds=_attempt_duration_seconds(attempt, quiz))


def _quiz_status(user, course_id, quiz_id, quiz):
    attempts = _quiz_attempts_for(user, course_id, quiz_id)
    now = datetime.now(timezone.utc)
    max_attempts = _quiz_max_attempts(quiz)
    policy = _quiz_attempt_policy(
        user,
        course_id,
        quiz_id,
        attempts,
        now,
        max_attempts=max_attempts,
    )
    passed = any(item.get("status") == "submitted" and item.get("passed") is True for item in attempts)
    locked_until = policy.get("lockedUntil")
    completed_count = min(
        max_attempts,
        max(0, int(policy.get("completedAttempts", 0) or 0)),
    )
    return {
        "maxAttempts": max_attempts,
        "attemptsUsed": completed_count,
        "attemptsRemaining": max(0, max_attempts - completed_count),
        "passed": passed,
        "lockedUntil": locked_until,
        "serverTime": now,
    }, attempts


def _quiz_pass_percentage(quiz):
    value = quiz.get("passingPercentage")
    if value is None or value == "":
        return 70.0
    try:
        passing_percentage = float(value)
    except (TypeError, ValueError):
        return None
    if not 1 <= passing_percentage <= 100:
        return None
    return passing_percentage


def _student_question(question):
    return {
        key: _id_value(value)
        for key, value in question.items()
        if key not in {"correctOptionIndices", "correctOptionIndex", "correctAnswer", "correctAnswerIndex", "answer"}
    }


def _validated_quiz_selection(question, selected):
    options = question.get("options")
    if not isinstance(selected, list) or not isinstance(options, list):
        return None
    if (
        any(type(index) is not int or index < 0 or index >= len(options) for index in selected)
        or len(set(selected)) != len(selected)
        or (question.get("type") != "multiple-select" and len(selected) > 1)
    ):
        return None
    return sorted(selected)


def _public_quiz_attempt(attempt):
    result = _document(attempt)
    if result is None:
        return None
    result["questions"] = [
        _student_question(question)
        for question in result.get("questions", [])
        if isinstance(question, dict)
    ]
    return result


class StudentQuizAttemptView(StudentAPIView):
    parser_classes = [JSONParser]

    def _context(self, request, course_id, quiz_id):
        enrollment = collection("enrollments").find_one(
            _enrollment_query(request.user, course_id=course_id)
        )
        course = _course_document(course_id)
        quiz = _find_quiz(course or {}, quiz_id) if course else None
        if enrollment is None or course is None or quiz is None:
            return None, None, None
        return enrollment, course, quiz

    def get(self, request, course_id, quiz_id):
        _enrollment, _course, quiz = self._context(request, course_id, quiz_id)
        if quiz is None:
            return Response({"message": "Quiz not found."}, status=status.HTTP_404_NOT_FOUND)
        quiz_status, attempts = _quiz_status(request.user, course_id, quiz_id, quiz)
        active = next((item for item in attempts if item.get("status") == "started"), None)
        if active is not None:
            if datetime.now(timezone.utc) >= _quiz_attempt_deadline(active, quiz):
                return self.post(request, course_id, quiz_id, str(active["_id"]))
            quiz_status["activeAttemptId"] = str(active["_id"])
        return Response({
            "quizStatus": quiz_status,
            "activeAttempt": _public_quiz_attempt(active) if active else None,
        })

    def patch(self, request, course_id, quiz_id, attempt_id):
        enrollment, _course, quiz = self._context(request, course_id, quiz_id)
        if enrollment is None:
            return Response({"message": "Enrollment or quiz not found."}, status=status.HTTP_404_NOT_FOUND)
        object_id = _object_id(attempt_id)
        question_object_id = _object_id(request.data.get("questionId"))
        if object_id is None or question_object_id is None:
            return Response(
                {"message": "A valid quiz attempt and question ID are required."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        attempt_query = _combine(
            _user_query(request.user),
            {"_id": object_id, "status": "started"},
            _course_query(course_id),
            {"quizId": str(quiz_id)},
        )
        attempts = collection("quiz_attempts")
        attempt = attempts.find_one(attempt_query)
        if attempt is None:
            return Response({"message": "Quiz attempt not found."}, status=status.HTTP_404_NOT_FOUND)
        now = datetime.now(timezone.utc)
        if now >= _quiz_attempt_deadline(attempt, quiz):
            return self.post(request, course_id, quiz_id, str(object_id))
        if attempt.get("deadlineAt") is not None:
            attempt_query = _combine(attempt_query, {"deadlineAt": {"$gt": now}})
        quiz_status, user_attempts = _quiz_status(request.user, course_id, quiz_id, quiz)
        policy = _quiz_attempt_policy(
            request.user,
            course_id,
            quiz_id,
            user_attempts,
            max_attempts=_quiz_max_attempts(quiz),
        )
        if (
            quiz_status["attemptsRemaining"] <= 0
            or quiz_status["passed"]
            or str(policy.get("activeAttemptId")) != str(object_id)
        ):
            return Response(
                {"message": "This quiz attempt is no longer active."},
                status=status.HTTP_409_CONFLICT,
            )

        question_id = str(question_object_id)
        question = next(
            (
                item for item in attempt.get("questions", [])
                if isinstance(item, dict)
                and str(_object_id(item.get("_id") or item.get("id"))) == question_id
            ),
            None,
        )
        if question is None:
            return Response(
                {"message": "Question not found in this quiz attempt."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        selected = _validated_quiz_selection(
            question,
            request.data.get("selectedOptionIndices"),
        )
        if selected is None:
            return Response(
                {"message": "The selected answer is invalid for this question."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        answer = {"questionId": question_id, "selectedOptionIndices": selected}
        existing_answer = any(
            isinstance(item, dict) and str(item.get("questionId")) == question_id
            for item in attempt.get("answers", [])
        )
        if existing_answer:
            updated = attempts.find_one_and_update(
                _combine(attempt_query, {"answers.questionId": question_id}),
                {"$set": {
                    "answers.$.selectedOptionIndices": selected,
                    "updatedAt": now,
                }},
                return_document=ReturnDocument.AFTER,
            )
        else:
            updated = attempts.find_one_and_update(
                _combine(attempt_query, {"answers.questionId": {"$ne": question_id}}),
                {"$push": {"answers": answer}, "$set": {"updatedAt": now}},
                return_document=ReturnDocument.AFTER,
            )
            if updated is None:
                updated = attempts.find_one_and_update(
                    _combine(attempt_query, {"answers.questionId": question_id}),
                    {"$set": {
                        "answers.$.selectedOptionIndices": selected,
                        "updatedAt": now,
                    }},
                    return_document=ReturnDocument.AFTER,
                )
        if updated is None:
            return Response(
                {"message": "The quiz attempt is no longer active."},
                status=status.HTTP_409_CONFLICT,
            )
        return Response({"attempt": _public_quiz_attempt(updated), "answer": answer})

    def post(self, request, course_id, quiz_id, attempt_id=None):
        enrollment, course, quiz = self._context(request, course_id, quiz_id)
        if enrollment is None:
            return Response({"message": "Enrollment or quiz not found."}, status=status.HTTP_404_NOT_FOUND)
        quiz_status, attempts = _quiz_status(request.user, course_id, quiz_id, quiz)
        if attempt_id is None:
            question_language = request.data.get("language", "en")
            if question_language not in {"en", "fr"}:
                return Response(
                    {"message": "Quiz language must be English or French."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if quiz_status["passed"]:
                return Response(
                    {"message": "This quiz has already been passed.", "quizStatus": quiz_status},
                    status=status.HTTP_423_LOCKED,
                )
            if quiz_status["attemptsRemaining"] <= 0:
                return Response(
                    {"message": "No quiz attempts remain.", "quizStatus": quiz_status},
                    status=status.HTTP_423_LOCKED,
                )
            active = next((item for item in attempts if item.get("status") == "started"), None)
            if active is not None:
                active = _ensure_attempt_question_ids(active)
                if active is None:
                    return Response(
                        {"message": "The active quiz attempt changed. Reload the quiz and try again."},
                        status=status.HTTP_409_CONFLICT,
                    )
                questions = active.get("questions", [])
                return Response({
                    "attempt": _public_quiz_attempt(active),
                    "questions": [_student_question(item) for item in questions],
                    "quizStatus": quiz_status,
                })
            passing_percentage = _quiz_pass_percentage(quiz)
            if passing_percentage is None:
                return Response(
                    {"message": "The Admin must configure a valid passing percentage before this quiz can start."},
                    status=status.HTTP_409_CONFLICT,
                )
            questions_by_language = quiz.get("questionsByLanguage")
            localized_questions = (
                questions_by_language.get(question_language)
                if isinstance(questions_by_language, dict)
                else None
            )
            questions = (
                localized_questions
                if isinstance(localized_questions, list) and localized_questions
                else quiz.get("questions", [])
            )
            if not isinstance(questions, list) or not questions:
                return Response({"message": "Quiz has no questions."}, status=status.HTTP_404_NOT_FOUND)
            snapshot = [dict(item) for item in questions if isinstance(item, dict)]
            if not snapshot:
                return Response({"message": "Quiz has no questions."}, status=status.HTTP_404_NOT_FOUND)
            _ensure_question_ids(snapshot)
            now = datetime.now(timezone.utc)
            policy = _quiz_attempt_policy(
                request.user,
                course_id,
                quiz_id,
                attempts,
                now,
                max_attempts=_quiz_max_attempts(quiz),
            )
            attempt_id = ObjectId()
            policy_update = collection("quiz_attempt_policies").find_one_and_update(
                {
                    "_id": policy["_id"],
                    "completedAttempts": {"$lt": _quiz_max_attempts(quiz)},
                    "lockedUntil": None,
                    "activeAttemptId": None,
                },
                {"$set": {"activeAttemptId": str(attempt_id), "updatedAt": now}},
                return_document=ReturnDocument.AFTER,
            )
            if policy_update is None:
                refreshed_status, refreshed_attempts = _quiz_status(
                    request.user,
                    course_id,
                    quiz_id,
                    quiz,
                )
                active = next(
                    (item for item in refreshed_attempts if item.get("status") == "started"),
                    None,
                )
                if active is not None:
                    return Response({
                        "attempt": _public_quiz_attempt(active),
                        "questions": [_student_question(item) for item in active.get("questions", [])],
                        "quizStatus": refreshed_status,
                    })
                return Response(
                    {"message": "No quiz attempts remain." if refreshed_status["attemptsRemaining"] <= 0 else "The quiz attempt could not be started. Please try again.", "quizStatus": refreshed_status},
                    status=status.HTTP_423_LOCKED if refreshed_status["attemptsRemaining"] <= 0 else status.HTTP_409_CONFLICT,
                )
            attempt = {
                "_id": attempt_id,
                "studentId": request.user.id,
                "courseId": str(course_id),
                "quizId": str(quiz_id),
                "enrollmentId": str(enrollment["_id"]),
                "status": "started",
                "startedAt": now,
                "createdAt": now,
                "timeLimitMinutes": int(quiz.get("timeLimitMinutes", 0) or 0),
                "durationSeconds": _quiz_duration_seconds(quiz),
                "deadlineAt": now + timedelta(seconds=_quiz_duration_seconds(quiz)),
                "passingPercentage": passing_percentage,
                "policyCycleId": policy["cycleId"],
                "questions": snapshot,
                "answers": [],
            }
            try:
                collection("quiz_attempts").insert_one(attempt)
            except (PyMongoError, RuntimeError):
                collection("quiz_attempt_policies").find_one_and_update(
                    {"_id": policy["_id"], "activeAttemptId": str(attempt_id)},
                    {"$set": {"activeAttemptId": None, "updatedAt": datetime.now(timezone.utc)}},
                    return_document=ReturnDocument.AFTER,
                )
                logger.exception("Could not save quiz attempt.")
                return Response(
                    {"message": "The quiz attempt could not be saved. Please try again."},
                    status=status.HTTP_503_SERVICE_UNAVAILABLE,
                )
            return Response({
                "attempt": _public_quiz_attempt(attempt),
                "questions": [_student_question(item) for item in snapshot],
                "quizStatus": _quiz_status(request.user, course_id, quiz_id, quiz)[0],
            }, status=status.HTTP_201_CREATED)

        object_id = _object_id(attempt_id)
        if object_id is None:
            return Response({"message": "Quiz attempt not found."}, status=status.HTTP_404_NOT_FOUND)
        attempt = collection("quiz_attempts").find_one(
            _combine(
                _user_query(request.user),
                {"_id": object_id, "quizId": str(quiz_id)},
                _course_query(course_id),
            )
        )
        if attempt is None or attempt.get("status") != "started":
            return Response({"message": "Quiz attempt not found."}, status=status.HTTP_404_NOT_FOUND)
        now = datetime.now(timezone.utc)
        time_expired = now >= _quiz_attempt_deadline(attempt, quiz)
        policy = _quiz_attempt_policy(
            request.user,
            course_id,
            quiz_id,
            attempts,
            max_attempts=_quiz_max_attempts(quiz),
        )
        if (
            quiz_status["attemptsRemaining"] <= 0
            or str(policy.get("activeAttemptId")) != str(object_id)
        ):
            return Response(
                {"message": "This quiz attempt is no longer available for submission.", "quizStatus": quiz_status},
                status=status.HTTP_423_LOCKED,
            )
        submitted_answers = request.data.get("answers")
        if not time_expired and not isinstance(submitted_answers, list):
            return Response({"message": "Quiz answers are required."}, status=status.HTTP_400_BAD_REQUEST)
        if time_expired:
            submitted_answers = []
        questions = [item for item in attempt.get("questions", []) if isinstance(item, dict)]
        questions_by_id = {}
        for question in questions:
            question_object_id = _object_id(question.get("_id") or question.get("id"))
            if question_object_id is None or str(question_object_id) in questions_by_id:
                return Response(
                    {"message": "The saved quiz questions have invalid or duplicate IDs."},
                    status=status.HTTP_409_CONFLICT,
                )
            questions_by_id[str(question_object_id)] = question

        answers_by_id = {}
        for answer in ([] if time_expired else submitted_answers):
            if not isinstance(answer, dict):
                return Response({"message": "The quiz answers are invalid."}, status=status.HTTP_400_BAD_REQUEST)
            question_object_id = _object_id(answer.get("questionId"))
            if question_object_id is None:
                return Response(
                    {"message": "Each answer must include a valid question ID."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            question_id = str(question_object_id)
            if question_id not in questions_by_id or question_id in answers_by_id:
                return Response(
                    {"message": "The quiz contains an unknown or duplicate answer."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            selected = _validated_quiz_selection(
                questions_by_id[question_id],
                answer.get("selectedOptionIndices"),
            )
            if selected is None:
                return Response(
                    {"message": "A quiz answer contains invalid option selections."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            answers_by_id[question_id] = selected

        persisted_answers = {}
        for item in attempt.get("answers", []):
            if not isinstance(item, dict):
                continue
            persisted_id = _object_id(item.get("questionId"))
            if persisted_id is not None:
                if str(persisted_id) in persisted_answers:
                    return Response(
                        {"message": "The saved quiz attempt contains duplicate answers."},
                        status=status.HTTP_409_CONFLICT,
                    )
                persisted = _validated_quiz_selection(
                    questions_by_id.get(str(persisted_id), {}),
                    item.get("selectedOptionIndices"),
                )
                if persisted is None:
                    return Response(
                        {"message": "A saved quiz answer contains invalid option selections."},
                        status=status.HTTP_409_CONFLICT,
                    )
                persisted_answers[str(persisted_id)] = persisted

        if time_expired:
            answers_by_id = dict(persisted_answers)
        questions_needing_answers = [] if time_expired else [
            str(index + 1)
            for index, question in enumerate(questions)
            if not persisted_answers.get(
                str(_object_id(question.get("_id") or question.get("id")))
            )
        ]
        if questions_needing_answers:
            question_label = "Question" if len(questions_needing_answers) == 1 else "Questions"
            return Response(
                {
                    "message": (
                        f"Save answers for {question_label} "
                        f"{', '.join(questions_needing_answers)} before submitting the quiz."
                    )
                },
                status=status.HTTP_409_CONFLICT,
            )
        if not time_expired and set(answers_by_id) != set(questions_by_id):
            return Response(
                {"message": "The final submission must include each quiz question exactly once."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        score_points = 0.0
        total_points = 0.0
        correct_answer_count = 0
        saved_answers = []
        for question_index, question in enumerate(questions):
            question_id = str(_object_id(question.get("_id") or question.get("id")))
            selected = answers_by_id.get(question_id, []) if time_expired else answers_by_id[question_id]
            persisted = persisted_answers.get(question_id, [])
            if not selected and not time_expired:
                return Response(
                    {"message": f"Answer Question {question_index + 1} before submitting the quiz."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if not time_expired and selected != persisted:
                return Response(
                    {"message": f"Save the answer for Question {question_index + 1} before submitting."},
                    status=status.HTTP_409_CONFLICT,
                )
            correct = question.get("correctOptionIndices")
            if correct is None and question.get("correctOptionIndex") is not None:
                correct = [question["correctOptionIndex"]]
            if correct is None and question.get("correctAnswerIndex") is not None:
                correct = [question["correctAnswerIndex"]]
            correct = correct if isinstance(correct, list) else [correct] if correct is not None else []
            options = question.get("options")
            if (
                not isinstance(options, list)
                or any(type(index) is not int for index in correct)
                or any(type(index) is not int or index < 0 or index >= len(options) for index in correct)
                or len(set(correct)) != len(correct)
                or (question.get("type") != "multiple-select" and len(correct) > 1)
            ):
                return Response(
                    {"message": "The quiz contains an invalid configured answer key."},
                    status=status.HTTP_409_CONFLICT,
                )
            correct = sorted(correct)
            selected = sorted(selected)
            try:
                points = float(question.get("marks", question.get("points", 1)))
            except (TypeError, ValueError):
                points = -1
            if not math.isfinite(points) or points < 0:
                return Response(
                    {"message": "The quiz contains invalid marks configured by the Admin."},
                    status=status.HTTP_409_CONFLICT,
                )
            total_points += points
            is_correct = selected == correct and bool(correct)
            if is_correct:
                score_points += points
                correct_answer_count += 1
            saved_answers.append({
                "questionId": question_id,
                "selectedOptionIndices": selected,
                "correctOptionIndices": correct,
            })
        score = round(score_points * 100 / total_points, 2) if total_points else 0
        pass_percentage = _quiz_pass_percentage(
            {"passingPercentage": attempt.get("passingPercentage", quiz.get("passingPercentage"))}
        )
        if pass_percentage is None:
            return Response(
                {"message": "The Admin has not configured a valid passing percentage for this quiz."},
                status=status.HTTP_409_CONFLICT,
            )
        updated = collection("quiz_attempts").find_one_and_update(
            _combine(_user_query(request.user), {"_id": object_id, "status": "started"}),
            {"$set": {
                "status": "submitted",
                "answers": saved_answers,
                "earnedPoints": score_points,
                "totalPoints": total_points,
                "scorePercentage": score,
                "correctAnswers": correct_answer_count,
                "incorrectAnswers": len(attempt.get("questions", [])) - correct_answer_count,
                "passed": score >= pass_percentage,
                "submittedAt": now,
                "submissionReason": "time_expired" if time_expired else "student",
                "updatedAt": now,
            }},
            return_document=ReturnDocument.AFTER,
        )
        if updated is None:
            return Response({"message": "Quiz attempt has already been submitted."}, status=status.HTTP_409_CONFLICT)
        try:
            _record_completed_quiz_attempt(
                request.user,
                course_id,
                quiz_id,
                updated,
                now,
                max_attempts=_quiz_max_attempts(quiz),
            )
        except (PyMongoError, RuntimeError):
            logger.exception("Could not update the quiz attempt policy after submission.")
            return Response(
                {"message": "Your quiz was submitted, but the attempt policy update is pending. Refresh to check the result."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        if _is_hustler_user(request.user):
            _create_notification_best_effort(
                recipient_id=request.user.id,
                event_key=f"quiz-result:{request.user.id}:{updated.get('_id')}",
                notification_type="quiz_result",
                title=f"{quiz.get('title') or 'Quiz'} result available",
                message=(
                    f"{course.get('title') or 'Your course'} · Score: {updated.get('scorePercentage', 0)}% · "
                    f"{'Passed' if updated.get('passed') is True else 'Not passed'}."
                ),
                link=f"/student/course/{course_id}/learn?activity={quiz_id}&activityType=quiz",
                metadata={
                    "courseId": str(course_id),
                    "quizId": str(quiz_id),
                    "attemptId": str(updated.get("_id")),
                    "scorePercentage": updated.get("scorePercentage"),
                    "passed": updated.get("passed") is True,
                },
            )
        try:
            course_progress = refresh_course_progress(
                request.user.id,
                enrollment,
                course,
                student=request.user,
            )
        except (PyMongoError, RuntimeError):
            logger.exception("Quiz was submitted but course progress could not be updated.")
            return Response(
                {"message": "Your quiz was submitted, but course progress could not be updated. Refresh to check the result."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        updated_public = _document(updated)
        for question in updated_public.get("questions", []):
            if isinstance(question, dict):
                for key in ("correctOptionIndices", "correctOptionIndex", "correctAnswer", "correctAnswerIndex", "answer"):
                    question.pop(key, None)
        return Response({
            "attempt": updated_public,
            "quizStatus": _quiz_status(request.user, course_id, quiz_id, quiz)[0],
            "courseProgress": course_progress["percentage"],
        })


def _find_lesson(course, lesson_id):
    return next(
        (
            lesson for lesson in _course_lessons(course)
            if str(lesson.get("_id")) == str(lesson_id)
        ),
        None,
    )


def _attention_check_message(key, language):
    messages = {
        "unavailable": {
            "en": "The attention check is unavailable for this lesson.",
            "fr": "Le contrôle d’attention n’est pas disponible pour cette leçon.",
        },
        "no_questions": {
            "en": "No attention-check questions are configured in English.",
            "fr": "Aucune question de vérification de l’attention n’est configurée en français.",
        },
        "invalid_language": {
            "en": "The attention-check language is invalid.",
            "fr": "La langue du contrôle d’attention n’est pas valide.",
        },
        "invalid_trigger": {
            "en": "Attention-check trigger is invalid.",
            "fr": "Le déclencheur du contrôle d’attention n’est pas valide.",
        },
        "invalid_session": {
            "en": "Attention-check session is invalid.",
            "fr": "La session du contrôle d’attention n’est pas valide.",
        },
        "invalid_action": {
            "en": "Attention-check action was not found.",
            "fr": "L’action du contrôle d’attention est introuvable.",
        },
        "response_not_found": {
            "en": "Attention-check response not found.",
            "fr": "La réponse au contrôle d’attention est introuvable.",
        },
        "window_active": {
            "en": "The 10-second response window is still active.",
            "fr": "Le délai de réponse de 10 secondes est toujours actif.",
        },
        "window_ended": {
            "en": "The 10-second response window has ended.",
            "fr": "Le délai de réponse de 10 secondes est terminé.",
        },
        "invalid_answer": {
            "en": "Attention-check answer is invalid.",
            "fr": "La réponse au contrôle d’attention n’est pas valide.",
        },
    }
    return messages[key]["fr" if language == "fr" else "en"]


def _localized_attention_question(question, language):
    translations = question.get("translations")
    localized = translations.get(language) if isinstance(translations, dict) else None
    if language == "en":
        localized = {
            **question,
            **(localized if isinstance(localized, dict) else {}),
        }
    elif not isinstance(localized, dict):
        return None

    prompt = localized.get("prompt")
    options = localized.get("options")
    if not isinstance(prompt, str) or not prompt.strip() or not isinstance(options, list) or not options:
        return None

    result = {
        key: value
        for key, value in question.items()
        if key not in {"prompt", "options", "correctOptionIndices", "explanation", "translations"}
    }
    result["prompt"] = prompt
    result["options"] = options
    for key in ("correctOptionIndices", "explanation"):
        value = localized.get(key)
        if value is not None:
            result[key] = value
    return result


class StudentAttentionCheckView(StudentAPIView):
    parser_classes = [JSONParser]

    def post(self, request, course_id, lesson_id, action):
        language = request.data.get("language", "en")
        if not isinstance(language, str) or language not in {"en", "fr"}:
            return Response(
                {"message": _attention_check_message("invalid_language", "en")},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if action == "start":
            session_id = request.data.get("sessionId")
            if not isinstance(session_id, str) or not session_id.strip():
                return Response(
                    {"message": _attention_check_message("invalid_session", language)},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            session_id = session_id.strip()[:128]
            try:
                trigger_index = int(request.data.get("triggerIndex", 0) or 0)
            except (TypeError, ValueError):
                return Response(
                    {"message": _attention_check_message("invalid_trigger", language)},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            if trigger_index < 0:
                return Response(
                    {"message": _attention_check_message("invalid_trigger", language)},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            course = _course_document(course_id)
            enrollment = collection("enrollments").find_one(
                _enrollment_query(request.user, course_id=course_id)
            )
            lesson = _find_lesson(course or {}, lesson_id) if course else None
            settings_data = lesson.get("attentionCheck", {}) if lesson else {}
            if (
                enrollment is None
                or lesson is None
                or not isinstance(settings_data, dict)
                or settings_data.get("enabled") is not True
            ):
                return Response(
                    {"message": _attention_check_message("unavailable", language)},
                    status=status.HTTP_404_NOT_FOUND,
                )
            questions = settings_data.get("questions", [])
            questions = [
                localized
                for item in questions
                if isinstance(item, dict)
                for localized in [_localized_attention_question(item, language)]
                if localized is not None
            ]
            if not questions:
                return Response(
                    {"message": _attention_check_message("no_questions", language)},
                    status=status.HTTP_404_NOT_FOUND,
                )

            responses = collection("attention_check_responses")
            response_scope = _combine(
                _user_query(request.user),
                {
                    "courseId": str(course_id),
                    "lessonId": str(lesson_id),
                    "sessionId": session_id,
                },
            )
            existing = responses.find_one({
                **response_scope,
                "triggerIndex": trigger_index,
            })
            if existing is not None:
                if existing.get("status") in {"answered", "not_answered"}:
                    return Response({
                        "recorded": True,
                        "status": existing["status"],
                    })
                question_snapshot = existing.get("questionSnapshot")
                if existing.get("status") == "pending" and isinstance(question_snapshot, dict):
                    now = datetime.now(timezone.utc)
                    return Response({
                        "responseId": str(existing["_id"]),
                        "questionId": str(existing.get("questionId", "")),
                        "question": question_snapshot,
                        "language": existing.get("language", language),
                        "presentedAt": existing.get("presentedAt", now),
                        "serverTime": now,
                    })

            used_records = responses.find(
                _combine(response_scope, {"questionId": {"$exists": True}}),
                {"questionId": 1},
            )
            used_question_ids = {
                str(record["questionId"])
                for record in used_records
                if record.get("questionId") is not None
            }
            available_questions = {}
            for index, item in enumerate(settings_data.get("questions", [])):
                if not isinstance(item, dict):
                    continue
                localized = _localized_attention_question(item, language)
                if localized is None:
                    continue
                raw_question_id = item.get("_id") or item.get("questionId")
                question_id = str(_id_value(raw_question_id)) if raw_question_id is not None else f"legacy-{index}"
                if question_id in used_question_ids or question_id in available_questions:
                    continue
                available_questions[question_id] = localized
            if not available_questions:
                return Response({"exhausted": True})

            question_id, question = secrets.choice(list(available_questions.items()))
            question = dict(question)
            for key in ("correctOptionIndices", "correctAnswer", "answer"):
                question.pop(key, None)
            question_snapshot = _student_question(question)
            now = datetime.now(timezone.utc)
            response_id = ObjectId()
            responses.insert_one({
                "_id": response_id,
                "studentId": request.user.id,
                "courseId": str(course_id),
                "lessonId": str(lesson_id),
                "sessionId": session_id,
                "language": language,
                "triggerIndex": trigger_index,
                "questionId": question_id,
                "questionSnapshot": question_snapshot,
                "optionCount": len(question.get("options", [])),
                "presentedAt": now,
                "expiresAt": now + timedelta(minutes=5),
                "status": "pending",
            })
            return Response({
                "responseId": str(response_id),
                "questionId": question_id,
                "question": question_snapshot,
                "language": language,
                "presentedAt": now,
                "serverTime": now,
            })
        if action != "submit":
            return Response(
                {"message": _attention_check_message("invalid_action", language)},
                status=status.HTTP_404_NOT_FOUND,
            )
        response_id = _object_id(request.data.get("responseId"))
        record = collection("attention_check_responses").find_one(
            _combine(
                _user_query(request.user),
                {"_id": response_id, "courseId": str(course_id), "lessonId": str(lesson_id)},
            )
        ) if response_id else None
        if record is None or record.get("status") != "pending":
            return Response(
                {"message": _attention_check_message("response_not_found", language)},
                status=status.HTTP_404_NOT_FOUND,
            )
        now = datetime.now(timezone.utc)
        not_answered = request.data.get("notAnswered") is True
        presented_at = _coerce_datetime(record.get("presentedAt"))
        if not_answered and now < presented_at + timedelta(seconds=10):
            return Response(
                {
                    "message": _attention_check_message("window_active", language),
                    "code": "window_active",
                },
                status=status.HTTP_409_CONFLICT,
            )
        if not not_answered and now > presented_at + timedelta(seconds=10):
            return Response(
                {
                    "message": _attention_check_message("window_ended", language),
                    "code": "window_ended",
                },
                status=status.HTTP_409_CONFLICT,
            )
        selected = request.data.get("selectedOptionIndices", [])
        if not not_answered and (
            not isinstance(selected, list)
            or any(
                not isinstance(index, int)
                or index < 0
                or index >= int(record.get("optionCount", 0))
                for index in selected
            )
        ):
            return Response(
                {"message": _attention_check_message("invalid_answer", language)},
                status=status.HTTP_400_BAD_REQUEST,
            )
        update = {
            "status": "not_answered" if not_answered else "answered",
            "selectedOptionIndices": selected,
            "respondedAt": now,
        }
        updated = collection("attention_check_responses").find_one_and_update(
            {"_id": response_id, "status": "pending"},
            {"$set": update},
            return_document=ReturnDocument.AFTER,
        )
        return Response({"recorded": updated is not None, "status": update["status"]})


def _cloudinary_pdf_file_response(resource, media_url, download):
    path_segments = urlparse(media_url).path.strip("/").split("/")
    if len(path_segments) < 4 or path_segments[1] != "raw":
        return Response({"message": "Course PDF metadata is invalid."}, status=status.HTTP_404_NOT_FOUND)

    delivery_type = path_segments[2]
    if delivery_type not in {"upload", "private", "authenticated"}:
        return Response({"message": "Course PDF delivery type is invalid."}, status=status.HTTP_404_NOT_FOUND)
    version_segment = path_segments[3] if re.fullmatch(r"v\d+", path_segments[3]) else ""
    recorded_version = resource.get("version")
    if recorded_version is not None and version_segment and str(recorded_version) != version_segment[1:]:
        return Response({"message": "Course PDF version metadata is invalid."}, status=status.HTTP_404_NOT_FOUND)

    resource_type = str(resource.get("resourceType") or "raw").lower()
    public_id = resource.get("publicId")
    if (
        resource_type != "raw"
        or not isinstance(public_id, str)
        or not public_id.startswith("aihustle-lms/")
        or ".." in public_id.split("/")
    ):
        return Response({"message": "Course PDF metadata is invalid."}, status=status.HTTP_404_NOT_FOUND)

    original_filename = (
        resource.get("originalName")
        or resource.get("fileName")
        or resource.get("title")
        or "resource.pdf"
    )
    filename = Path(str(original_filename).replace("\\", "/")).name
    if not filename.lower().endswith(".pdf"):
        filename = f"{filename}.pdf"

    try:
        configure_cloudinary()
        signed_url = private_download_url(
            public_id,
            "pdf",
            resource_type="raw",
            type=delivery_type,
            attachment=False,
            expires_at=int(datetime.now(timezone.utc).timestamp()) + 300,
        )
        cloudinary_file = urllib.request.urlopen(signed_url, timeout=30)
    except CloudinaryConfigurationError:
        logger.error("Cloudinary PDF delivery is not configured.")
        return Response(
            {"message": "PDF delivery is temporarily unavailable."},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )
    except urllib.error.HTTPError as exc:
        logger.warning("Cloudinary rejected an authenticated course PDF request (HTTP %s).", exc.code)
        return Response(
            {"message": "The course PDF could not be retrieved from storage."},
            status=status.HTTP_502_BAD_GATEWAY,
        )
    except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
        logger.warning("Cloudinary course PDF delivery failed (error type %s).", type(exc).__name__)
        return Response(
            {"message": "The course PDF could not be retrieved from storage."},
            status=status.HTTP_502_BAD_GATEWAY,
        )

    content_type = cloudinary_file.headers.get_content_type()
    if content_type not in {"application/pdf", "application/octet-stream"}:
        cloudinary_file.close()
        logger.warning("Cloudinary returned an unexpected content type for a course PDF.")
        return Response(
            {"message": "The course PDF could not be retrieved from storage."},
            status=status.HTTP_502_BAD_GATEWAY,
        )

    response = FileResponse(
        cloudinary_file,
        as_attachment=download,
        filename=filename,
        content_type="application/pdf",
    )
    response["Cache-Control"] = "private, no-store"
    response["X-Content-Type-Options"] = "nosniff"
    return response


class StudentCourseResourceFileView(StudentAPIView):
    def get(self, request, course_id, resource_id):
        course = _course_document(course_id)
        if course is None:
            return Response({"message": "Course resource not found."}, status=status.HTTP_404_NOT_FOUND)
        enrollment = collection("enrollments").find_one(
            _enrollment_query(request.user, course_id=course_id)
        )
        if enrollment is None:
            return Response({"message": "Enrollment not found."}, status=status.HTTP_404_NOT_FOUND)
        target_ids = {resource_id}
        public_id = request.query_params.get("publicId")
        if public_id:
            target_ids.add(str(public_id))
        resource = _find_resource(course, target_ids)
        if resource is None:
            return Response({"message": "Course resource not found."}, status=status.HTTP_404_NOT_FOUND)
        media_url = resource.get("secureUrl") or resource.get("url")
        if media_url and is_cloudinary_delivery_url(media_url):
            is_pdf = (
                str(resource.get("format") or "").lower().lstrip(".") == "pdf"
                or Path(urlparse(media_url).path).suffix.lower() == ".pdf"
            )
            if is_pdf:
                return _cloudinary_pdf_file_response(
                    resource,
                    media_url,
                    request.query_params.get("download") == "true",
                )
            return HttpResponseRedirect(media_url)
        file_id = _object_id(resource.get("fileId") or resource.get("file_id"))
        if file_id is None:
            return Response({"message": "This resource file is not stored in the LMS database."}, status=status.HTTP_404_NOT_FOUND)
        try:
            stream = GridFSBucket(get_database()).open_download_stream(file_id)
        except NoFile:
            return Response({"message": "Course resource file not found."}, status=status.HTTP_404_NOT_FOUND)
        filename = Path(resource.get("fileName") or resource.get("name") or "resource").name
        return FileResponse(
            stream,
            as_attachment=request.query_params.get("download") == "true",
            filename=filename,
            content_type=resource.get("fileType") or "application/octet-stream",
        )


def _find_resource(value, target_ids):
    if isinstance(value, dict):
        if str(value.get("_id") or value.get("publicId") or value.get("id") or "") in target_ids:
            if any(key in value for key in ("fileId", "file_id", "url", "publicId")):
                return value
        for child in value.values():
            result = _find_resource(child, target_ids)
            if result is not None:
                return result
    elif isinstance(value, list):
        for child in value:
            result = _find_resource(child, target_ids)
            if result is not None:
                return result
    return None


class StudentReferralCodeValidationView(APIView):
    permission_classes = [AllowAny]
    parser_classes = [JSONParser]

    def post(self, request):
        code = str(request.data.get("code", "")).strip().upper()
        if re.fullmatch(r"[A-Z0-9]{6}", code) is None:
            return Response(
                {"valid": False, "message": "Enter a valid referral code."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        referral = collection("referral_codes").find_one({"code": code})
        if (
            referral is None
            or referral.get("status") != "active"
            or _coerce_datetime(referral.get("expiresAt") or referral.get("expires_at"))
            <= datetime.now(timezone.utc)
        ):
            return Response(
                {"valid": False, "message": "This referral code is invalid, expired, or already used."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return Response({"valid": True, "code": code})

