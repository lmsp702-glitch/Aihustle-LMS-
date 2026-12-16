import logging
import math
import re
from datetime import datetime, timezone

from bson import ObjectId
from bson.errors import InvalidId
from pymongo import ReturnDocument
from pymongo.errors import PyMongoError
from rest_framework import serializers, status
from rest_framework.generics import GenericAPIView
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from authentication.approval import is_hustler_account
from authentication.permissions import IsMainAdmin
from admin_api.media_views import _is_course_asset
from core.cloudinary_storage import (
    CloudinaryConfigurationError,
    CloudinaryStorageError,
    MediaValidationError,
    delete_media,
)
from core.mongodb import collection
from core.quiz_duration import normalize_course_quiz_durations
from core.student_notifications import create_student_notification


logger = logging.getLogger(__name__)


class StudentDirectoryQuerySerializer(serializers.Serializer):
    page = serializers.IntegerField(min_value=1, default=1, required=False)
    pageSize = serializers.IntegerField(min_value=1, max_value=100, default=25, required=False)
    tab = serializers.ChoiceField(
        choices=("all", "independent", "college"),
        default="all",
        required=False,
    )
    filterType = serializers.ChoiceField(
        choices=("all", "independent", "college"),
        default="all",
        required=False,
    )
    search = serializers.CharField(required=False, allow_blank=True, max_length=200)
    collegeId = serializers.CharField(required=False, allow_blank=True, max_length=100)


class AdminDirectoryResponseSerializer(serializers.Serializer):
    students = serializers.ListField(child=serializers.DictField(), required=False)
    colleges = serializers.ListField(child=serializers.DictField(), required=False)
    courses = serializers.ListField(child=serializers.DictField(), required=False)
    enrollments = serializers.ListField(child=serializers.DictField(), required=False)
    stats = serializers.DictField(required=False)
    total = serializers.IntegerField(required=False)
    page = serializers.IntegerField(required=False)
    pageSize = serializers.IntegerField(required=False)


class AdminCourseWriteSerializer(serializers.Serializer):
    title = serializers.CharField(max_length=200)
    description = serializers.CharField(min_length=10, max_length=1000)
    detailedDescription = serializers.CharField(required=False, allow_blank=True, max_length=10000)
    category = serializers.CharField(max_length=100, required=False, default="Other")
    difficulty = serializers.ChoiceField(
        choices=("beginner", "intermediate", "advanced", "all-levels"),
        required=False,
        default="beginner",
    )
    thumbnailUrl = serializers.URLField(required=False, allow_blank=True, max_length=2048)
    thumbnailPublicId = serializers.CharField(required=False, allow_blank=True, max_length=255)
    learningObjectives = serializers.ListField(
        child=serializers.CharField(), required=False, default=list
    )
    prerequisites = serializers.ListField(
        child=serializers.CharField(), required=False, default=list
    )
    tags = serializers.ListField(child=serializers.CharField(), required=False, default=list)
    skills = serializers.ListField(child=serializers.CharField(), required=False, default=list)
    practicalBenefits = serializers.ListField(
        child=serializers.CharField(), required=False, default=list
    )
    estimatedDurationMinutes = serializers.IntegerField(min_value=0, required=False, default=0)
    generateCertificate = serializers.BooleanField(required=False, default=True)
    assignments = serializers.ListField(
        child=serializers.DictField(), required=False, default=list
    )
    quizzes = serializers.ListField(child=serializers.DictField(), required=False, default=list)
    status = serializers.ChoiceField(
        choices=("draft", "published"), required=False, default="published"
    )
    modules = serializers.ListField(child=serializers.DictField(), required=False, default=list)

    def validate(self, attrs):
        issues = []
        attention_issues = []

        def integer_value(value):
            if isinstance(value, bool):
                return None
            try:
                number = float(value)
            except (TypeError, ValueError):
                return None
            if not math.isfinite(number) or not number.is_integer():
                return None
            return int(number)

        def validate_assignment(assignment, label):
            total_value = assignment.get("points")
            if total_value is None:
                total_value = assignment.get("maximumMarks")
            if total_value is None:
                total_value = assignment.get("maximum_marks", 100)
            try:
                total_marks = float(total_value)
            except (TypeError, ValueError):
                total_marks = 0
            if isinstance(total_value, bool) or not math.isfinite(total_marks) or total_marks <= 0:
                issues.append(f"{label}: total marks must be greater than zero.")
                return

            passing_value = assignment.get("passingMarks", assignment.get("passing_marks"))
            if passing_value is None or passing_value == "":
                return
            try:
                passing_marks = float(passing_value)
            except (TypeError, ValueError):
                passing_marks = 0
            if (
                isinstance(passing_value, bool)
                or not math.isfinite(passing_marks)
                or passing_marks <= 0
                or passing_marks > total_marks
            ):
                issues.append(
                    f"{label}: passing marks must be greater than zero and no higher than total marks."
                )

        def validate_attention_check(lesson, label):
            versions = lesson.get("languageVersions")
            versions = versions if isinstance(versions, dict) else {}
            english = versions.get("en")
            french = versions.get("fr")
            english = english if isinstance(english, dict) else {}
            french = french if isinstance(french, dict) else {}
            enabled_languages = []
            if (
                (english.get("videoUrl") or lesson.get("videoUrl"))
                and (english.get("videoPublicId") or lesson.get("videoPublicId"))
            ):
                enabled_languages.append("en")
            if french.get("videoUrl") and french.get("videoPublicId"):
                enabled_languages.append("fr")
            if not enabled_languages:
                return

            if "attentionCheck" not in lesson:
                return
            attention = lesson.get("attentionCheck")
            if not isinstance(attention, dict):
                attention_issues.append(f"{label}: attention-check settings must be an object.")
                return

            questions = attention.get("questions", [])
            if not isinstance(questions, list):
                attention_issues.append(f"{label}: attention-check questions must be a list.")
                return

            def selected_for_language(question, language):
                selected = question.get("selectedForPlaybackByLanguage")
                if isinstance(selected, dict):
                    return selected.get(language) is True
                return question.get("selectedForPlayback") is True

            questions_during_video = integer_value(attention.get("questionsDuringVideo"))
            min_interval = integer_value(attention.get("minIntervalSeconds"))
            max_interval = integer_value(attention.get("maxIntervalSeconds"))
            if questions_during_video is None or not 1 <= questions_during_video <= 100:
                attention_issues.append(f"{label}: configure 1 to 100 attention questions.")
            if (
                min_interval is None
                or max_interval is None
                or not 10 <= min_interval <= 7200
                or not min_interval <= max_interval <= 7200
            ):
                attention_issues.append(f"{label}: configure valid attention-check intervals.")

            for language in ("en", "fr"):
                selected_count = sum(
                    1
                    for question in questions
                    if isinstance(question, dict) and selected_for_language(question, language)
                )
                if questions_during_video is not None and selected_count > questions_during_video:
                    attention_issues.append(
                        f"{label}: select no more than {questions_during_video} {language.upper()} attention questions for playback."
                    )
                if (
                    attention.get("enabled") is True
                    and language in enabled_languages
                    and questions_during_video is not None
                    and selected_count != questions_during_video
                ):
                    attention_issues.append(
                        f"{label}: select exactly {questions_during_video} {language.upper()} attention questions for playback."
                    )

            for question_index, question in enumerate(questions, start=1):
                question_label = f"{label} question {question_index}"
                if not isinstance(question, dict):
                    attention_issues.append(f"{question_label}: question must be an object.")
                    continue
                if not isinstance(question.get("selectedForPlayback"), bool):
                    attention_issues.append(f"{question_label}: playback selection must be specified.")
                translations = question.get("translations")
                translations = translations if isinstance(translations, dict) else {}
                selected_by_language = question.get("selectedForPlaybackByLanguage")
                if selected_by_language is not None and (
                    not isinstance(selected_by_language, dict)
                    or any(
                        language not in {"en", "fr"} or not isinstance(selected, bool)
                        for language, selected in selected_by_language.items()
                    )
                ):
                    attention_issues.append(
                        f"{question_label}: playback selections must be specified per language."
                    )
                question_type = question.get("type", "multiple-choice")
                if question_type not in {"multiple-choice", "multiple-select", "true-false"}:
                    attention_issues.append(f"{question_label}: question type is invalid.")
                    continue

                root_options = question.get("options")
                has_english_root = (
                    isinstance(question.get("prompt"), str)
                    and bool(question["prompt"].strip())
                ) or (
                    isinstance(root_options, list)
                    and any(isinstance(option, str) and option.strip() for option in root_options)
                    and not (
                        question_type == "true-false"
                        and root_options == ["True", "False"]
                    )
                ) or (
                    isinstance(question.get("explanation"), str)
                    and bool(question["explanation"].strip())
                )
                available_languages = [
                    language
                    for language in ("en", "fr")
                    if language in translations
                    or (
                        language == "en"
                        and "en" not in translations
                        and has_english_root
                    )
                ]
                if not available_languages:
                    attention_issues.append(
                        f"{question_label}: provide at least one English or French question version."
                    )

                validation_languages = list(available_languages)
                selected_languages = (
                    [
                        language
                        for language in ("en", "fr")
                        if selected_by_language.get(language) is True
                    ]
                    if isinstance(selected_by_language, dict)
                    else enabled_languages if question.get("selectedForPlayback") is True else []
                )
                validation_languages.extend(
                    language for language in selected_languages
                    if language not in validation_languages
                )
                for language in validation_languages:
                    localized = translations.get(language)
                    localized = localized if isinstance(localized, dict) else {}
                    if language == "en":
                        localized = {**question, **localized}
                    prompt = localized.get("prompt")
                    options = localized.get("options")
                    correct_indices = localized.get("correctOptionIndices")
                    valid = (
                        isinstance(prompt, str)
                        and bool(prompt.strip())
                        and isinstance(options, list)
                        and 2 <= len(options) <= 10
                        and all(isinstance(option, str) and option.strip() for option in options)
                        and isinstance(correct_indices, list)
                        and len(correct_indices) >= (2 if question_type == "multiple-select" else 1)
                        and (
                            question_type == "multiple-select"
                            or len(correct_indices) == 1
                        )
                        and all(
                            isinstance(index, int)
                            and not isinstance(index, bool)
                            and 0 <= index < len(options)
                            for index in correct_indices
                        )
                        and len(set(correct_indices)) == len(correct_indices)
                    )
                    if question_type == "true-false":
                        expected_options = ["Vrai", "Faux"] if language == "fr" else ["True", "False"]
                        valid = valid and options == expected_options
                    if not valid:
                        attention_issues.append(
                            f"{question_label}: complete a valid {language.upper()} question version."
                        )

        for index, assignment in enumerate(attrs.get("assignments", []), start=1):
            validate_assignment(assignment, f"Course-level assignment {index}")
        for module_index, module in enumerate(attrs.get("modules", []), start=1):
            module_assignments = module.get("assignments") or []
            if not isinstance(module_assignments, list):
                issues.append(f"Module {module_index} assignments must be a list.")
                module_assignments = []
            for assignment_index, assignment in enumerate(module_assignments, start=1):
                if not isinstance(assignment, dict):
                    issues.append(f"Module {module_index} assignment {assignment_index} must be an object.")
                    continue
                validate_assignment(
                    assignment,
                    f"Module {module_index} assignment {assignment_index}",
                )
            content_items = module.get("contentItems") or []
            if not isinstance(content_items, list):
                issues.append(f"Module {module_index} content items must be a list.")
                content_items = []
            video_lessons = []
            for item_index, item in enumerate(content_items, start=1):
                if not isinstance(item, dict):
                    issues.append(f"Module {module_index} content item {item_index} must be an object.")
                    continue
                if str(item.get("type", "")).lower() == "video-lesson":
                    video_lessons.append((item, f"Module {module_index} lesson {item_index}"))
                if str(item.get("type", "")).lower() == "assignment":
                    validate_assignment(
                        item,
                        f"Module {module_index} item {item_index}",
                    )
            if not video_lessons:
                legacy_lessons = module.get("lessons") or module.get("videoLessons") or []
                if isinstance(legacy_lessons, list):
                    video_lessons = [
                        (lesson, f"Module {module_index} lesson {lesson_index}")
                        for lesson_index, lesson in enumerate(legacy_lessons, start=1)
                        if isinstance(lesson, dict)
                    ]
            for lesson, label in video_lessons:
                validate_attention_check(lesson, label)

        if issues or attention_issues:
            errors = {}
            if issues:
                errors["assignmentMarks"] = issues
            if attention_issues:
                errors["attentionQuestions"] = attention_issues
            raise serializers.ValidationError(errors)
        normalize_course_quiz_durations(attrs)
        return attrs


class AdminCourseStatusSerializer(serializers.Serializer):
    status = serializers.ChoiceField(choices=("draft", "published"))


def _id_string(value):
    return str(value) if value is not None else ""


_UNAVAILABLE_STUDENT_FIELDS = {
    "email not available",
    "n/a",
    "name not available",
    "not available",
    "not provided",
    "not set",
    "null",
    "none",
    "unknown",
    "unavailable",
    "undefined",
}


def _available_student_field(*values):
    for value in values:
        if not isinstance(value, str):
            continue
        value = value.strip()
        if value and value.casefold() not in _UNAVAILABLE_STUDENT_FIELDS:
            return value
    return ""


def _json_value(value):
    if isinstance(value, ObjectId):
        return str(value)
    if isinstance(value, dict):
        return {key: _json_value(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_json_value(item) for item in value]
    return value


def _student_type(user):
    student_type = user.get("studentType") or user.get("student_type")
    if student_type in {"college", "independent"}:
        return student_type
    return "college" if user.get("collegeId") or user.get("college_id") else "independent"


def _student_query(validated_data):
    clauses = [{"role": "student"}]
    student_type = validated_data.get("filterType")
    tab = validated_data.get("tab")
    if student_type == "all":
        student_type = tab
    if student_type == "independent":
        clauses.append({
            "$and": [
                {
                    "$or": [
                        {"studentType": "independent"},
                        {"student_type": "independent"},
                        {"accountType": {"$in": ["hustler", "external", "independent"]}},
                        {"account_type": {"$in": ["hustler", "external", "independent"]}},
                    ]
                },
                {"studentType": {"$ne": "college"}},
                {"student_type": {"$ne": "college"}},
            ]
        })
    elif student_type == "college":
        clauses.append({
            "$or": [
                {"studentType": "college"},
                {"student_type": "college"},
                {"collegeId": {"$exists": True}},
                {"college_id": {"$exists": True}},
            ]
        })

    college_id = validated_data.get("collegeId", "").strip()
    if college_id:
        try:
            object_id = ObjectId(college_id)
        except (InvalidId, TypeError):
            object_id = None
        ids = [college_id]
        if object_id is not None:
            ids.append(object_id)
        clauses.append({
            "$or": [
                {field: value}
                for field in ("collegeId", "college_id")
                for value in ids
            ]
        })

    search = validated_data.get("search", "").strip()
    if search:
        expression = re.escape(search)
        clauses.append({
            "$or": [
                {field: {"$regex": expression, "$options": "i"}}
                for field in (
                    "name",
                    "fullName",
                    "full_name",
                    "email",
                    "username",
                    "studentId",
                    "student_id",
                )
            ]
        })
    return {"$and": clauses}


def _public_student(user):
    college_id = user.get("collegeId") or user.get("college_id")
    return {
        "_id": _id_string(user.get("_id")),
        "id": _id_string(user.get("_id")),
        "fullName": user.get("fullName") or user.get("full_name") or user.get("name") or "",
        "name": user.get("name") or user.get("fullName") or user.get("full_name") or "",
        "email": user.get("email", ""),
        "username": user.get("username", ""),
        "studentType": _student_type(user),
        "studentId": user.get("studentId") or user.get("student_id") or "",
        "collegeId": _id_string(college_id) if college_id else "",
        "approvalStatus": user.get("approvalStatus") or user.get("approval_status"),
        "status": user.get("status", "active"),
        "createdAt": user.get("createdAt") or user.get("created_at"),
        "department": user.get("department", ""),
        "batch": user.get("batch", ""),
    }


class AdminStudentDirectoryView(GenericAPIView):
    permission_classes = [IsAuthenticated, IsMainAdmin]
    serializer_class = StudentDirectoryQuerySerializer

    def get(self, request):
        serializer = self.get_serializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        query = _student_query(values)
        page = values["page"]
        page_size = values["pageSize"]
        students = collection("users")
        cursor = students.find(
            query,
            {"password": 0, "password_hash": 0, "passwordHash": 0},
        ).sort([("createdAt", -1), ("created_at", -1)])
        records = cursor.skip((page - 1) * page_size).limit(page_size)
        return Response({
            "students": [_public_student(record) for record in records],
            "total": students.count_documents(query),
            "page": page,
            "pageSize": page_size,
        })


class AdminStudentReferralCodesView(GenericAPIView):
    permission_classes = [IsAuthenticated, IsMainAdmin]

    def get(self, request, student_id):
        student_type = request.query_params.get("studentType", "").strip()
        if student_type not in {"college", "independent"}:
            return Response(
                {"message": "A valid student type is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        student_ids = [student_id]
        try:
            student_ids.append(ObjectId(student_id))
        except (InvalidId, TypeError):
            pass

        try:
            student = collection("users").find_one({
                "_id": {"$in": student_ids},
                "role": "student",
            })
            if student is None or _student_type(student) != student_type:
                return Response(
                    {"message": "Student not found."},
                    status=status.HTTP_404_NOT_FOUND,
                )

            owner_query = {
                "$or": [
                    {field: value}
                    for field in ("studentId", "student_id", "userId", "user_id")
                    for value in student_ids
                ]
            }
            records = collection("referral_codes").find(owner_query).sort(
                [("createdAt", -1), ("created_at", -1)]
            ).limit(100)
            codes = []
            for record in records:
                item = _json_value(dict(record))
                item.setdefault("createdAt", item.get("created_at"))
                item.setdefault("expiresAt", item.get("expires_at"))
                item.setdefault("status", "active")
                used_by = item.get("usedBy") or item.get("used_by")
                item["usedBy"] = used_by if isinstance(used_by, list) else []
                use_count = item.get("uses", 0)
                item["hasUsedBy"] = bool(
                    item["usedBy"]
                    or (isinstance(use_count, (int, float)) and use_count > 0)
                    or str(item["status"]).lower() in {"used", "redeemed"}
                )
                codes.append(item)
        except (PyMongoError, RuntimeError):
            logger.exception(
                "Could not load referral codes for an admin student view.",
                extra={"student_id": student_id},
            )
            return Response(
                {"message": "Student referral codes could not be loaded. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        return Response({"codes": codes})


class AdminCollegeDirectoryView(GenericAPIView):
    permission_classes = [IsAuthenticated, IsMainAdmin]
    serializer_class = AdminDirectoryResponseSerializer

    def get(self, request):
        records = collection("colleges").find().limit(1000)
        colleges = []
        for record in records:
            college = _json_value(dict(record))
            college_id = _id_string(college.get("_id"))
            college["_id"] = college_id
            college["id"] = college_id
            college.setdefault("status", "active")
            colleges.append(college)
        return Response({"colleges": colleges})


def _public_course(course):
    result = _json_value(dict(course))
    course_id = _id_string(result.get("_id"))
    result["_id"] = course_id
    result["id"] = course_id
    result.setdefault("title", result.get("name", ""))
    result.setdefault("status", "draft")
    return result


def _course_asset_references(course):
    assets = set()
    id_fields = {
        "thumbnailPublicId": "image",
        "videoPublicId": "video",
        "transcriptPublicId": "raw",
        "subtitlePublicId": "raw",
    }

    def visit(value):
        if isinstance(value, dict):
            for field, resource_type in id_fields.items():
                public_id = value.get(field)
                if _is_course_asset(public_id, resource_type):
                    assets.add((public_id, resource_type))
            public_id = value.get("publicId")
            resource_type = value.get("resourceType") or "raw"
            if _is_course_asset(public_id, resource_type):
                assets.add((public_id, resource_type))
            for nested in value.values():
                visit(nested)
        elif isinstance(value, list):
            for nested in value:
                visit(nested)

    visit(course)
    return assets


def _course_is_published(course):
    return (
        str(course.get("status", "")).lower() == "published"
        or course.get("published") is True
        or course.get("isPublished") is True
        or course.get("is_published") is True
    )


def _cleanup_deleted_course_assets(course):
    assets = _course_asset_references(course)
    course_id = course.get("_id")
    course_ids = [str(course_id)]
    if isinstance(course_id, ObjectId):
        course_ids.append(course_id)
    cleanup_failed = False

    try:
        for asset in collection("media_assets").find({
            "courseId": {"$in": course_ids},
        }):
            public_id = asset.get("publicId")
            resource_type = asset.get("resourceType") or "raw"
            if _is_course_asset(public_id, resource_type):
                assets.add((public_id, resource_type))
    except (PyMongoError, RuntimeError):
        logger.exception(
            "Could not look up all media assets for a deleted course.",
            extra={"course_id": str(course_id)},
        )
        cleanup_failed = True

    try:
        other_courses = collection("courses").find({"_id": {"$ne": course_id}})
        shared_assets = set()
        for other_course in other_courses:
            shared_assets.update(_course_asset_references(other_course))
    except (PyMongoError, RuntimeError):
        logger.exception(
            "Could not check shared media assets for a deleted course.",
            extra={"course_id": str(course_id)},
        )
        return True

    for public_id, resource_type in assets - shared_assets:
        try:
            delete_media(public_id, resource_type)
            collection("media_assets").delete_many({"publicId": public_id})
        except (
            CloudinaryConfigurationError,
            CloudinaryStorageError,
            MediaValidationError,
            PyMongoError,
            RuntimeError,
        ):
            logger.exception(
                "Could not clean up a media asset for a deleted course.",
                extra={"course_id": str(course_id), "public_id": public_id},
            )
            cleanup_failed = True
    return cleanup_failed


def _notify_enrolled_hustlers_of_course_update(course):
    course_id = course.get("_id")
    if course_id is None:
        return
    course_values = [course_id, str(course_id)]
    try:
        course_values.append(ObjectId(str(course_id)))
    except (InvalidId, TypeError):
        pass
    enrollments = collection("enrollments").find({
        "$or": [
            {"courseId": {"$in": course_values}},
            {"course_id": {"$in": course_values}},
        ]
    }).limit(20000)
    recipient_ids = set()
    for enrollment in enrollments:
        if str(enrollment.get("status", "")).lower() == "cancelled":
            continue
        student_id = (
            enrollment.get("userId")
            or enrollment.get("user_id")
            or enrollment.get("studentId")
            or enrollment.get("student_id")
        )
        if isinstance(student_id, dict):
            student_id = student_id.get("_id") or student_id.get("id")
        if student_id is None:
            continue
        user_values = [student_id, str(student_id)]
        try:
            user_values.append(ObjectId(str(student_id)))
        except (InvalidId, TypeError):
            pass
        student = collection("users").find_one({"_id": {"$in": user_values}})
        if is_hustler_account(student):
            recipient_ids.add(str(student.get("_id") or student_id))

    updated_at = course.get("updated_at") or course.get("updatedAt") or datetime.now(timezone.utc)
    timestamp = updated_at.isoformat() if isinstance(updated_at, datetime) else str(updated_at)
    course_title = course.get("title") or course.get("name") or "Your course"
    for recipient_id in recipient_ids:
        create_student_notification(
            recipient_id=recipient_id,
            event_key=f"course-updated:{recipient_id}:{course_id}:{timestamp}",
            notification_type="course_updated",
            title="Course updated",
            message=f"{course_title} has new or updated learning content.",
            link=f"/student/course/{course_id}/learn",
            metadata={"courseId": str(course_id), "updatedAt": timestamp},
        )


def _ensure_saved_quiz_id(quiz):
    quiz.pop("_localId", None)
    try:
        quiz_id = ObjectId(str(quiz.get("_id"))) if quiz.get("_id") else None
    except (InvalidId, TypeError):
        quiz_id = None
    quiz["_id"] = quiz_id or ObjectId()
    used_question_ids = set()
    for question in quiz.get("questions", []) or []:
        if not isinstance(question, dict):
            continue
        question.pop("_localId", None)
        question_id = question.get("_id") or question.get("id")
        try:
            question_id = ObjectId(str(question_id)) if question_id else None
        except (InvalidId, TypeError):
            question_id = None
        if question_id is None or str(question_id) in used_question_ids:
            question_id = ObjectId()
        question["_id"] = question_id
        used_question_ids.add(str(question_id))
    questions_by_language = quiz.get("questionsByLanguage")
    french_questions = questions_by_language.get("fr") if isinstance(questions_by_language, dict) else None
    for question in french_questions if isinstance(french_questions, list) else []:
        if not isinstance(question, dict):
            continue
        question.pop("_localId", None)
        question_id = question.get("_id") or question.get("id")
        try:
            question_id = ObjectId(str(question_id)) if question_id else None
        except (InvalidId, TypeError):
            question_id = None
        if question_id is None or str(question_id) in used_question_ids:
            question_id = ObjectId()
        question["_id"] = question_id
        used_question_ids.add(str(question_id))
    return quiz["_id"]


def _assign_saved_assignment_ids(course):
    seen = set()

    def assign_id(assignment):
        if not isinstance(assignment, dict):
            return
        assignment_id = assignment.get("_id") or assignment.get("id")
        try:
            assignment_id = ObjectId(str(assignment_id)) if assignment_id else None
        except (InvalidId, TypeError):
            assignment_id = None
        if assignment_id is None or str(assignment_id) in seen:
            assignment_id = ObjectId()
        assignment["_id"] = assignment_id
        seen.add(str(assignment_id))

    for assignment in course.get("assignments", []) or []:
        assign_id(assignment)
    for module in course.get("modules", []) or []:
        if not isinstance(module, dict):
            continue
        for assignment in module.get("assignments", []) or []:
            assign_id(assignment)
        for item in module.get("contentItems", []) or []:
            if isinstance(item, dict) and str(item.get("type", "")).lower() == "assignment":
                assign_id(item)


def _assign_saved_quiz_ids(course):
    for quiz in course.get("quizzes", []):
        if isinstance(quiz, dict):
            _ensure_saved_quiz_id(quiz)

    for module in course.get("modules", []):
        if not isinstance(module, dict):
            continue
        module_quiz = module.get("quiz")
        content_items = module.get("contentItems")
        quiz_items = [
            item for item in (content_items if isinstance(content_items, list) else [])
            if isinstance(item, dict) and item.get("type") == "quiz"
        ]
        item_quizzes = [
            item.get("quiz") if isinstance(item.get("quiz"), dict) else item
            for item in quiz_items
        ]

        if isinstance(module_quiz, dict) and item_quizzes:
            first_item_quiz = item_quizzes[0]
            module_quiz_id = module_quiz.get("_id")
            first_item_quiz_id = first_item_quiz.get("_id")
            if module_quiz_id and not first_item_quiz_id:
                first_item_quiz["_id"] = module_quiz_id
            elif first_item_quiz_id and not module_quiz_id:
                module_quiz["_id"] = first_item_quiz_id
            elif not module_quiz_id and not first_item_quiz_id:
                module_quiz["_id"] = ObjectId()
                first_item_quiz["_id"] = module_quiz["_id"]

        if isinstance(module_quiz, dict):
            _ensure_saved_quiz_id(module_quiz)
            if item_quizzes:
                first_item_quiz = item_quizzes[0]
                first_item_quiz["_id"] = module_quiz["_id"]
                for module_question, item_question in zip(
                    module_quiz.get("questions", []) or [],
                    first_item_quiz.get("questions", []) or [],
                ):
                    if isinstance(module_question, dict) and isinstance(item_question, dict):
                        item_question["_id"] = module_question["_id"]
                module_versions = module_quiz.get("questionsByLanguage")
                item_versions = first_item_quiz.get("questionsByLanguage")
                module_french_questions = (
                    module_versions.get("fr", [])
                    if isinstance(module_versions, dict)
                    else []
                )
                item_french_questions = (
                    item_versions.get("fr", [])
                    if isinstance(item_versions, dict)
                    else []
                )
                if not isinstance(module_french_questions, list):
                    module_french_questions = []
                if not isinstance(item_french_questions, list):
                    item_french_questions = []
                for module_question, item_question in zip(
                    module_french_questions,
                    item_french_questions,
                ):
                    if isinstance(module_question, dict) and isinstance(item_question, dict):
                        item_question["_id"] = module_question["_id"]
        for quiz in item_quizzes:
            _ensure_saved_quiz_id(quiz)


def _course_content_items(course):
    items = []
    seen = set()

    def add(content_type, item, location):
        if not isinstance(item, dict):
            return
        item_id = item.get("_id") or item.get("id")
        title = item.get("title") or item.get("name") or ""
        key = (
            (content_type, str(item_id))
            if item_id is not None
            else (content_type, str(title).strip().casefold() or location)
        )
        if key in seen:
            return
        seen.add(key)
        items.append({
            "id": str(item_id) if item_id is not None else "",
            "type": content_type,
            "title": str(title).strip() or content_type.title(),
        })

    for index, lesson in enumerate(course.get("lessons", []) or []):
        add("lesson", lesson, f"course-lesson-{index}")
    for index, video in enumerate(course.get("videoLessons", []) or []):
        add("video", video, f"course-video-{index}")
    for index, quiz in enumerate(course.get("quizzes", []) or []):
        add("quiz", quiz, f"course-quiz-{index}")
    for index, assignment in enumerate(course.get("assignments", []) or []):
        add("assignment", assignment, f"course-assignment-{index}")

    for module_index, module in enumerate(course.get("modules", []) or []):
        if not isinstance(module, dict):
            continue
        for index, lesson in enumerate(module.get("lessons", []) or []):
            add("lesson", lesson, f"module-{module_index}-lesson-{index}")
        for index, video in enumerate(module.get("videoLessons", []) or []):
            add("video", video, f"module-{module_index}-video-{index}")
        for index, assignment in enumerate(module.get("assignments", []) or []):
            add("assignment", assignment, f"module-{module_index}-assignment-{index}")
        if isinstance(module.get("quiz"), dict):
            add("quiz", module["quiz"], f"module-{module_index}-quiz")
        for index, content in enumerate(module.get("contentItems", []) or []):
            if not isinstance(content, dict):
                continue
            content_type = str(content.get("type") or "").strip().lower().replace("_", "-")
            type_map = {
                "video": "video",
                "video-lesson": "video",
                "lesson": "lesson",
                "quiz": "quiz",
                "assignment": "assignment",
            }
            normalized_type = type_map.get(content_type)
            if not normalized_type:
                continue
            nested_key = {
                "lesson": "lesson",
                "quiz": "quiz",
                "assignment": "assignment",
            }.get(normalized_type)
            nested = content.get(nested_key) if nested_key else None
            item = {**nested, **content} if isinstance(nested, dict) else content
            add(normalized_type, item, f"module-{module_index}-content-{index}")
    return items


def _content_update_history(existing_course, course_data, now, action="updated"):
    previous_items = _course_content_items(existing_course or {})
    previous_keys = {
        (item["type"], item["id"] or item["title"].casefold())
        for item in previous_items
    }
    added = [
        item for item in _course_content_items(course_data)
        if (item["type"], item["id"] or item["title"].casefold()) not in previous_keys
    ]
    history = existing_course.get("contentUpdateHistory", []) if existing_course else []
    if not isinstance(history, list):
        history = []
    return [{
        "updatedAt": now,
        "action": action,
        "added": added,
    }, *[entry for entry in history if isinstance(entry, dict)][:19]]


class AdminCourseDirectoryView(GenericAPIView):
    permission_classes = [IsAuthenticated, IsMainAdmin]
    serializer_class = AdminDirectoryResponseSerializer

    def get(self, request):
        courses = list(collection("courses").find().limit(2000))
        enrolled_students = set()
        enrollments = collection("enrollments")
        for field in ("studentId", "student_id", "userId", "user_id"):
            enrolled_students.update(
                _id_string(value)
                for value in enrollments.distinct(field)
                if value is not None
            )
        published = sum(
            1
            for course in courses
            if str(course.get("status", "")).lower() == "published"
            or course.get("published") is True
            or course.get("isPublished") is True
        )
        return Response({
            "courses": [_public_course(course) for course in courses],
            "stats": {
                "totalCourses": len(courses),
                "publishedCourses": published,
                "draftCourses": len(courses) - published,
                "totalEnrolledStudents": len(enrolled_students),
            },
        })

    def post(self, request):
        serializer = AdminCourseWriteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        now = datetime.now(timezone.utc)
        course = {
            **serializer.validated_data,
            "created_at": now,
            "created_by": str(request.user.id),
        }
        _assign_saved_assignment_ids(course)
        _assign_saved_quiz_ids(course)
        course["contentUpdateHistory"] = [{
            "updatedAt": now,
            "action": "created",
            "added": _course_content_items(course),
        }]
        try:
            result = collection("courses").insert_one(course)
        except (PyMongoError, RuntimeError):
            logger.exception("Could not create course in MongoDB.")
            return Response(
                {"message": "MongoDB could not save the course. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        course["_id"] = result.inserted_id
        return Response(
            {"course": _public_course(course), "message": "Course created."},
            status=status.HTTP_201_CREATED,
        )


class AdminCourseDetailView(GenericAPIView):
    permission_classes = [IsAuthenticated, IsMainAdmin]
    serializer_class = AdminCourseWriteSerializer

    def put(self, request, course_id):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        course_data = serializer.validated_data
        _assign_saved_assignment_ids(course_data)
        _assign_saved_quiz_ids(course_data)
        try:
            object_id = ObjectId(course_id)
            course_queries = [{"_id": object_id}]
        except (InvalidId, TypeError):
            course_queries = []
        course_queries.append({"_id": course_id})
        try:
            courses = collection("courses")
            existing_course = None
            for course_query in course_queries:
                existing_course = courses.find_one(course_query)
                if existing_course is not None:
                    break
            if existing_course is None:
                return Response(
                    {"detail": "Course not found."},
                    status=status.HTTP_404_NOT_FOUND,
                )
            now = datetime.now(timezone.utc)
            course_data["contentUpdateHistory"] = _content_update_history(
                existing_course,
                course_data,
                now,
            )
            course = None
            for course_query in course_queries:
                course = courses.find_one_and_update(
                    course_query,
                    {
                        "$set": {
                            **course_data,
                            "updated_at": now,
                        }
                    },
                    return_document=ReturnDocument.AFTER,
                )
                if course is not None:
                    break
        except (PyMongoError, RuntimeError):
            logger.exception("Could not update course in MongoDB.")
            return Response(
                {"message": "MongoDB could not save the course. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        if course is None:
            return Response(
                {"detail": "Course not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        try:
            _notify_enrolled_hustlers_of_course_update(course)
        except (PyMongoError, RuntimeError, ValueError):
            logger.exception(
                "Course changes were saved but enrolled Hustler notifications could not be created.",
                extra={"course_id": str(course.get("_id"))},
            )
        return Response({"course": _public_course(course), "message": "Course saved."})

    def delete(self, request, course_id):
        courses = collection("courses")
        try:
            object_id = ObjectId(course_id)
            course_queries = [{"_id": object_id}]
        except (InvalidId, TypeError):
            course_queries = []
        course_queries.append({"_id": course_id})

        try:
            course = None
            for course_query in course_queries:
                course = courses.find_one(course_query)
                if course is not None:
                    break
        except (PyMongoError, RuntimeError):
            logger.exception("Could not find course to delete.")
            return Response(
                {"message": "MongoDB could not load the course. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        if course is None:
            return Response({"detail": "Course not found."}, status=status.HTTP_404_NOT_FOUND)
        if _course_is_published(course):
            return Response(
                {"message": "Only draft courses can be deleted."},
                status=status.HTTP_409_CONFLICT,
            )

        delete_query = {"_id": course["_id"]}
        if "status" in course:
            delete_query["status"] = course["status"]
        else:
            delete_query["status"] = {"$exists": False}
        for field in ("published", "isPublished", "is_published"):
            delete_query[field] = {"$ne": True}
        try:
            result = courses.delete_one(delete_query)
        except (PyMongoError, RuntimeError):
            logger.exception("Could not delete draft course.")
            return Response(
                {"message": "MongoDB could not delete the course. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        if not result.deleted_count:
            return Response(
                {"message": "The course changed before it could be deleted. Refresh and try again."},
                status=status.HTTP_409_CONFLICT,
            )

        cleanup_failed = _cleanup_deleted_course_assets(course)
        return Response({
            "deleted": True,
            "message": "Draft course deleted.",
            "assetCleanupFailed": cleanup_failed,
        })


class AdminCourseStatusView(GenericAPIView):
    permission_classes = [IsAuthenticated, IsMainAdmin]
    serializer_class = AdminCourseStatusSerializer

    def patch(self, request, course_id):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        course_status = serializer.validated_data["status"]
        is_published = course_status == "published"
        try:
            object_id = ObjectId(course_id)
            course_queries = [{"_id": object_id}]
        except (InvalidId, TypeError):
            course_queries = []
        course_queries.append({"_id": course_id})

        try:
            courses = collection("courses")
            course = None
            for course_query in course_queries:
                course = courses.find_one_and_update(
                    course_query,
                    {
                        "$set": {
                            "status": course_status,
                            "published": is_published,
                            "isPublished": is_published,
                            "is_published": is_published,
                            "updated_at": datetime.now(timezone.utc),
                        }
                    },
                    return_document=ReturnDocument.AFTER,
                )
                if course is not None:
                    break
        except (PyMongoError, RuntimeError):
            logger.exception("Could not update course status in MongoDB.")
            return Response(
                {"message": "MongoDB could not update the course status. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        if course is None:
            return Response({"detail": "Course not found."}, status=status.HTTP_404_NOT_FOUND)

        action = "published" if is_published else "moved to draft"
        return Response({
            "course": _public_course(course),
            "message": f"Course {action}.",
        })


class AdminEnrollmentDirectoryView(GenericAPIView):
    permission_classes = [IsAuthenticated, IsMainAdmin]
    serializer_class = AdminDirectoryResponseSerializer

    def get(self, request):
        users = {}
        for user in collection("users").find(
            {"role": "student"},
            {"password": 0, "password_hash": 0, "passwordHash": 0},
        ).limit(20000):
            user_id = _id_string(user.get("_id"))
            if not user_id:
                continue
            full_name = _available_student_field(
                user.get("fullName"),
                user.get("full_name"),
                user.get("name"),
            )
            name = _available_student_field(
                user.get("name"),
                user.get("fullName"),
                user.get("full_name"),
            )
            email = _available_student_field(user.get("email"))
            if not full_name or not name or not email:
                continue
            users[user_id] = {
                "_id": user_id,
                "name": name,
                "fullName": full_name,
                "email": email,
                "studentId": user.get("studentId") or user.get("student_id") or "",
                "studentType": _student_type(user),
            }

        courses = {
            _id_string(course.get("_id")): {
                "_id": _id_string(course.get("_id")),
                "title": course.get("title") or course.get("name") or "",
            }
            for course in collection("courses").find({}, {"title": 1, "name": 1}).limit(2000)
        }
        records = collection("enrollments").find().sort(
            [("createdAt", -1), ("created_at", -1)]
        ).limit(20000)
        enrollments = []
        for record in records:
            enrollment = _json_value(dict(record))
            raw_user_id = (
                enrollment.get("userId")
                or enrollment.get("user_id")
                or enrollment.get("studentId")
                or enrollment.get("student_id")
            )
            raw_course_id = enrollment.get("courseId") or enrollment.get("course_id")
            if isinstance(raw_user_id, dict):
                raw_user_id = raw_user_id.get("_id") or raw_user_id.get("id")
            if isinstance(raw_course_id, dict):
                raw_course_id = raw_course_id.get("_id") or raw_course_id.get("id")
            user_id = _id_string(raw_user_id)
            course_id = _id_string(raw_course_id)
            student = users.get(user_id)
            if student is None:
                continue
            enrollment["_id"] = _id_string(enrollment.get("_id"))
            enrollment["userId"] = student
            enrollment["courseId"] = courses.get(course_id, {"_id": course_id})
            enrollment["enrollmentDate"] = (
                enrollment.get("enrollmentDate")
                or enrollment.get("enrolledAt")
                or enrollment.get("createdAt")
                or enrollment.get("created_at")
            )
            enrollment.setdefault("status", "enrolled")
            enrollments.append(enrollment)
        return Response({"enrollments": enrollments})
