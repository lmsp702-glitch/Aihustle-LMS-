import logging
import math
import urllib.error
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

from bson import ObjectId
from bson.errors import InvalidId
from django.http import FileResponse, HttpResponse
from django.utils.dateparse import parse_datetime
from gridfs import GridFSBucket
from gridfs.errors import NoFile
from pymongo.errors import PyMongoError
from rest_framework import serializers, status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from admin_api.directory_views import _json_value, _public_student, _student_query, _student_type
from authentication.permissions import IsMainAdmin
from core.cloudinary_storage import (
    CloudinaryConfigurationError,
    MediaValidationError,
    create_signed_raw_download_url,
    is_cloudinary_delivery_url,
)
from core.course_progress import calculate_course_progress
from core.mongodb import collection, get_database
from student_api.certificate_generation import CertificateRenderError, render_certificate_pdf
from student_api.views import (
    _course_activity_definitions,
    _course_assignments,
    _course_lessons,
    _course_quizzes,
)


logger = logging.getLogger(__name__)

MAX_REPORT_STUDENTS = 10000
MAX_REPORT_ENROLLMENTS = 20000


class StudentProgressQuerySerializer(serializers.Serializer):
    page = serializers.IntegerField(min_value=1, default=1)
    pageSize = serializers.IntegerField(min_value=1, max_value=100, default=25)
    search = serializers.CharField(required=False, allow_blank=True, max_length=100)
    courseId = serializers.CharField(required=False, allow_blank=True, max_length=100)
    completionStatus = serializers.ChoiceField(
        choices=("all", "completed", "in-progress", "not-started"),
        default="all",
    )
    dateFrom = serializers.DateField(required=False)
    dateTo = serializers.DateField(required=False)
    sortBy = serializers.ChoiceField(choices=("progress", "name", "lastActivity"), default="progress")
    sortOrder = serializers.ChoiceField(choices=("asc", "desc"), default="desc")

    def validate(self, attrs):
        if attrs.get("dateFrom") and attrs.get("dateTo") and attrs["dateFrom"] > attrs["dateTo"]:
            raise serializers.ValidationError({"dateTo": "End date must be on or after start date."})
        return attrs


def _id_values(value):
    if isinstance(value, dict):
        value = value.get("_id") or value.get("id")
    if value is None:
        return []
    values = [value]
    string_value = str(value)
    if string_value != value:
        values.append(string_value)
    try:
        object_id = ObjectId(string_value)
    except (InvalidId, TypeError):
        object_id = None
    if object_id is not None and object_id not in values:
        values.append(object_id)
    return values


def _field_query(fields, value):
    values = _id_values(value)
    if not values:
        return {"$or": []}
    return {"$or": [{field: {"$in": values}} for field in fields]}


def _student_query_for_id(student_id):
    return _field_query(("studentId", "student_id", "userId", "user_id"), student_id)


def _course_query_for_id(course_id):
    return _field_query(("courseId", "course_id"), course_id)


def _record_query(student_id=None, course_id=None):
    clauses = []
    if student_id is not None:
        clauses.append(_student_query_for_id(student_id))
    if course_id is not None:
        clauses.append(_course_query_for_id(course_id))
    return {"$and": clauses} if clauses else {}


def _document_id(document):
    return document.get("_id") or document.get("id")


def _enrollment_course_id(enrollment):
    return enrollment.get("courseId", enrollment.get("course_id"))


def _enrollment_student_id(enrollment):
    return (
        enrollment.get("studentId")
        or enrollment.get("student_id")
        or enrollment.get("userId")
        or enrollment.get("user_id")
    )


def _find_course(course_id):
    for candidate in _id_values(course_id):
        course = collection("courses").find_one({"_id": candidate})
        if course is not None:
            return course
    return None


def _find_student(student_id):
    for candidate in _id_values(student_id):
        student = collection("users").find_one(
            {"_id": candidate},
            {"password": 0, "password_hash": 0, "passwordHash": 0},
        )
        if student is not None:
            return student
    return None


def _records_for_student_course(name, student_id, course_id, limit=1000):
    return list(
        collection(name)
        .find(_record_query(student_id, course_id))
        .sort([("submittedAt", -1), ("createdAt", -1), ("created_at", -1)])
        .limit(limit)
    )


def _number(value):
    if isinstance(value, bool):
        return None
    try:
        result = float(value)
    except (TypeError, ValueError):
        return None
    return result if math.isfinite(result) else None


def _date_value(value):
    if isinstance(value, datetime):
        result = value
    elif isinstance(value, date):
        result = datetime.combine(value, datetime.min.time(), tzinfo=timezone.utc)
    elif isinstance(value, str):
        result = parse_datetime(value)
        if result is None:
            try:
                result = datetime.fromisoformat(value.replace("Z", "+00:00"))
            except ValueError:
                return None
    else:
        return None
    if result.tzinfo is None:
        return result.replace(tzinfo=timezone.utc)
    return result.astimezone(timezone.utc)


def _date_sort_value(value):
    parsed = _date_value(value)
    return parsed.timestamp() if parsed else 0


def _course_progress_data(course, enrollment, student_id):
    course_id = _enrollment_course_id(enrollment)
    if isinstance(course_id, dict):
        course_id = course_id.get("_id") or course_id.get("id")
    attempts = _records_for_student_course("quiz_attempts", student_id, course_id)
    submissions = _records_for_student_course("submissions", student_id, course_id)
    submissions.extend(
        _records_for_student_course("assignment_submissions", student_id, course_id)
    )
    if course is None:
        stored_percent = _number(enrollment.get("courseProgress"))
        status_value = str(enrollment.get("status") or "not-started").lower()
        if status_value == "in-progress":
            status_value = "in-progress"
        elif status_value != "completed":
            status_value = "not-started"
        return {
            "activities": [],
            "attempts": attempts,
            "submissions": submissions,
            "progress": {
                "completedCount": 0,
                "totalCount": 0,
                "percentage": stored_percent,
                "status": status_value,
            },
        }
    activities = _course_activity_definitions(course_id, course)
    progress = calculate_course_progress(activities, enrollment, attempts, submissions)
    return {
        "activities": activities,
        "attempts": attempts,
        "submissions": submissions,
        "progress": progress,
    }


def _overall_status(course_records):
    if not course_records:
        return "not-started"
    statuses = [record["progress"]["status"] for record in course_records]
    if all(value == "completed" for value in statuses):
        return "completed"
    if any(value in {"completed", "in-progress"} for value in statuses):
        return "in-progress"
    return "not-started"


def _overall_completion(course_records):
    completed = sum(record["progress"]["completedCount"] for record in course_records)
    total = sum(record["progress"]["totalCount"] for record in course_records)
    if total:
        return round(completed * 100 / total)
    stored_percentages = [
        record["progress"]["percentage"]
        for record in course_records
        if record["course"] is None and record["progress"]["percentage"] is not None
    ]
    return round(sum(stored_percentages) / len(stored_percentages)) if stored_percentages else None


def _last_activity_for_student(student_id):
    candidates = []
    for collection_name, date_fields in (
        ("learning_activity", ("updatedAt", "createdAt")),
        ("quiz_attempts", ("submittedAt", "updatedAt", "createdAt")),
        ("submissions", ("submittedAt", "reviewedAt", "createdAt", "created_at")),
        ("assignment_submissions", ("submittedAt", "reviewedAt", "createdAt", "created_at")),
        ("attention_check_responses", ("respondedAt", "presentedAt")),
        ("enrollments", ("updatedAt", "createdAt", "created_at")),
    ):
        records = collection(collection_name).find(_student_query_for_id(student_id)).limit(5000)
        for record in records:
            candidates.extend(record.get(field) for field in date_fields if record.get(field))
    valid = [item for item in candidates if _date_value(item)]
    return max(valid, key=_date_sort_value) if valid else None


def _student_course_records(student_id, enrollments):
    records = []
    for enrollment in enrollments:
        if str(enrollment.get("status", "")).lower() == "cancelled":
            continue
        course_id = _enrollment_course_id(enrollment)
        if isinstance(course_id, dict):
            course_id = course_id.get("_id") or course_id.get("id")
        course = _find_course(course_id) if course_id else None
        details = _course_progress_data(course, enrollment, student_id)
        progress = details["progress"]
        records.append({
            "enrollment": enrollment,
            "course": course,
            "courseId": str(course_id) if course_id is not None else "",
            "courseName": (
                (course or {}).get("title")
                or (course or {}).get("name")
                or "Course unavailable"
            ),
            **details,
        })
    return records


def _student_list_summary(user):
    student_id = _document_id(user)
    enrollments = list(
        collection("enrollments")
        .find(_student_query_for_id(student_id))
        .sort([("createdAt", -1), ("created_at", -1)])
        .limit(500)
    )
    course_records = _student_course_records(student_id, enrollments)
    return {
        "enrolledCourses": len(course_records),
        "completedCourses": sum(record["progress"]["status"] == "completed" for record in course_records),
        "completionPercent": _overall_completion(course_records),
        "completionStatus": _overall_status(course_records),
        "courseNames": [record["courseName"] for record in course_records],
        "lastActivityAt": _last_activity_for_student(student_id),
        "courseRecords": course_records,
    }


def _match_report_date(user, date_from, date_to):
    registered = _date_value(user.get("createdAt") or user.get("created_at"))
    if registered is None:
        return date_from is None and date_to is None
    if date_from and registered.date() < date_from:
        return False
    if date_to and registered.date() > date_to:
        return False
    return True


def _student_report_row(user, summary, course_id):
    course_records = summary["courseRecords"]
    if course_id:
        course_records = [record for record in course_records if record["courseId"] == course_id]
        if not course_records:
            return None
    return {
        **_public_student(user),
        "enrolledCourses": len(course_records),
        "courseNames": [record["courseName"] for record in course_records],
        "completionPercent": _overall_completion(course_records),
        "completionStatus": _overall_status(course_records),
        "lastActivityAt": summary["lastActivityAt"],
    }


def _quiz_details(attempts, course):
    quizzes = _course_quizzes(course or {})
    quiz_names = {
        str(item.get("_id") or item.get("id")): item.get("title") or item.get("name") or "Quiz"
        for item in quizzes
        if item.get("_id") is not None or item.get("id") is not None
    }
    result = []
    for attempt in attempts:
        quiz_id = attempt.get("quizId") or attempt.get("quiz_id")
        questions = attempt.get("questions") or attempt.get("questionSnapshot") or []
        answers = attempt.get("answers") or []
        answers_by_question = {
            str(answer.get("questionId")): answer
            for answer in answers
            if isinstance(answer, dict) and answer.get("questionId") is not None
        }
        question_results = []
        for index, question in enumerate(questions if isinstance(questions, list) else []):
            if not isinstance(question, dict):
                continue
            question_id = str(question.get("_id") or question.get("id") or question.get("questionId") or "")
            answer = answers_by_question.get(question_id)
            if answer is None and index < len(answers) and isinstance(answers[index], dict):
                answer = answers[index]
            answer = answer or {}
            correct_indices = answer.get("correctOptionIndices")
            if correct_indices is None:
                correct_indices = question.get("correctOptionIndices")
            if correct_indices is None and question.get("correctOptionIndex") is not None:
                correct_indices = [question["correctOptionIndex"]]
            if correct_indices is None and question.get("correctAnswerIndex") is not None:
                correct_indices = [question["correctAnswerIndex"]]
            selected_indices = answer.get("selectedOptionIndices")
            marks = _number(question.get("marks", question.get("points", 1)))
            is_submitted = attempt.get("status") == "submitted"
            is_correct = (
                bool(correct_indices)
                and isinstance(selected_indices, list)
                and sorted(selected_indices) == sorted(correct_indices)
            ) if is_submitted and isinstance(correct_indices, list) else None
            question_results.append({
                "id": question_id or str(index),
                "question": question.get("question") or question.get("text") or question.get("prompt") or f"Question {index + 1}",
                "options": _json_value(question.get("options") or []),
                "selectedOptionIndices": selected_indices if isinstance(selected_indices, list) else [],
                "correctOptionIndices": correct_indices if isinstance(correct_indices, list) else [],
                "marksObtained": marks if is_correct is True else 0 if is_correct is False else None,
                "maximumMarks": marks,
                "isCorrect": is_correct,
            })
        result.append({
            **_json_value(dict(attempt)),
            "id": str(_document_id(attempt) or ""),
            "quizName": attempt.get("quizName") or quiz_names.get(str(quiz_id), "Quiz"),
            "questionCount": len(questions) if isinstance(questions, list) else 0,
            "questionResults": question_results,
            "scorePercentage": _number(attempt.get("scorePercentage")),
            "earnedPoints": _number(attempt.get("earnedPoints")),
            "totalPoints": _number(attempt.get("totalPoints")),
            "submittedAt": attempt.get("submittedAt") or attempt.get("createdAt"),
        })
    return result


def _assignment_details(submissions, course):
    assignments = _course_assignments(course.get("_id"), course) if course else []
    assignment_names = {
        str(item.get("_id") or item.get("id")): item.get("title") or item.get("name") or "Assignment"
        for item in assignments
        if item.get("_id") is not None or item.get("id") is not None
    }
    assignment_maximums = {
        str(item.get("_id") or item.get("id")): _number(
            item.get("points", item.get("maximumMarks", item.get("maximum_marks")))
        )
        for item in assignments
        if item.get("_id") is not None or item.get("id") is not None
    }
    result = []
    seen = set()
    for submission in submissions:
        submission_id = str(_document_id(submission) or "")
        identity = submission_id or (
            str(submission.get("assignmentId") or submission.get("assignment_id") or ""),
            str(submission.get("submittedAt") or submission.get("createdAt") or ""),
        )
        if identity in seen:
            continue
        seen.add(identity)
        assignment_id = submission.get("assignmentId") or submission.get("assignment_id")
        review_status = str(
            submission.get("reviewStatus") or submission.get("status") or ""
        ).lower()
        marks = _number(submission.get("finalMarks"))
        if marks is None:
            marks = _number(submission.get("marksObtained"))
        maximum = _number(submission.get("maximumMarks"))
        if maximum is None:
            maximum = assignment_maximums.get(str(assignment_id))
        evaluation_status = (
            "evaluated"
            if review_status in {"approved", "rejected", "evaluated"}
            else "pending"
        )
        content_type = submission.get("fileType") or submission.get("fileFormat")
        if content_type and "/" not in str(content_type):
            content_type = {
                "pdf": "application/pdf",
                "txt": "text/plain",
            }.get(str(content_type).lower(), content_type)
        result.append({
            **_json_value(dict(submission)),
            "id": submission_id,
            "assignmentName": (
                submission.get("assignmentName")
                or assignment_names.get(str(assignment_id), "Assignment or practical submission")
            ),
            "submittedAt": submission.get("submittedAt") or submission.get("createdAt") or submission.get("created_at"),
            "marksObtained": marks,
            "maximumMarks": maximum,
            "evaluationStatus": evaluation_status,
            "academicStatus": str(submission.get("academicStatus") or "").title() or None,
            "feedback": submission.get("reviewComment") or submission.get("feedback"),
            "contentType": content_type,
            "fileUrl": (
                f"/admin/assignment-reviews/{submission_id}/file"
                if submission_id and (
                    submission.get("fileUrl")
                    or submission.get("file_url")
                    or submission.get("fileId")
                    or submission.get("file_id")
                )
                else None
            ),
        })
    submitted_assignment_ids = {
        str(item.get("assignmentId") or item.get("assignment_id"))
        for item in submissions
        if item.get("assignmentId") or item.get("assignment_id")
    }
    for assignment in assignments:
        assignment_id = assignment.get("_id") or assignment.get("id")
        if assignment_id is None or str(assignment_id) in submitted_assignment_ids:
            continue
        result.append({
            "id": f"not-submitted-{assignment_id}",
            "assignmentName": assignment.get("title") or assignment.get("name") or "Assignment",
            "submittedAt": None,
            "marksObtained": None,
            "maximumMarks": assignment_maximums.get(str(assignment_id)),
            "evaluationStatus": "not_submitted",
            "noSubmission": True,
            "fileName": None,
            "fileUrl": None,
        })
    return result, assignments


def _mark_summary(quiz_attempts, submissions, course=None):
    earned = 0.0
    maximum = 0.0
    recorded = False
    assignments = _course_assignments(course.get("_id"), course) if course else []
    assignment_maximums = {
        str(item.get("_id") or item.get("id")): _number(
            item.get("points", item.get("maximumMarks", item.get("maximum_marks")))
        )
        for item in assignments
        if item.get("_id") is not None or item.get("id") is not None
    }
    for attempt in quiz_attempts:
        score = _number(attempt.get("earnedPoints"))
        total = _number(attempt.get("totalPoints"))
        if score is not None and total is not None and total > 0:
            earned += score
            maximum += total
            recorded = True
    for submission in submissions:
        marks = _number(submission.get("finalMarks"))
        if marks is None:
            marks = _number(submission.get("marksObtained"))
        total = _number(submission.get("maximumMarks"))
        if total is None:
            total = assignment_maximums.get(
                str(submission.get("assignmentId") or submission.get("assignment_id"))
            )
        if marks is not None and total is not None and total > 0:
            earned += marks
            maximum += total
            recorded = True
    if not recorded or maximum <= 0:
        return None
    return {
        "marksObtained": round(earned, 2),
        "maximumMarks": round(maximum, 2),
        "percentage": round(earned * 100 / maximum),
    }


def _combine_mark_summaries(summaries):
    recorded = [item for item in summaries if item]
    if not recorded:
        return None
    earned = sum(item["marksObtained"] for item in recorded)
    maximum = sum(item["maximumMarks"] for item in recorded)
    return {
        "marksObtained": round(earned, 2),
        "maximumMarks": round(maximum, 2),
        "percentage": round(earned * 100 / maximum) if maximum else None,
    }


def _course_detail_record(course_record, learning_by_lesson):
    enrollment = course_record["enrollment"]
    course = course_record["course"] or {}
    lesson_list = _course_lessons(course)
    completed_ids = {str(item) for item in enrollment.get("completedLessonIds", []) or []}
    started_ids = {str(item) for item in enrollment.get("startedLessonIds", []) or []}
    watched_positions = enrollment.get("lessonWatchedPositions") or {}
    playback_positions = enrollment.get("lessonPlaybackPositions") or {}
    lessons = []
    for lesson in lesson_list:
        lesson_id = str(lesson.get("_id") or lesson.get("id") or "")
        if not lesson_id:
            continue
        if lesson_id in completed_ids:
            lesson_status = "completed"
        elif (
            lesson_id in started_ids
            or _number(playback_positions.get(lesson_id)) is not None
            or _number(watched_positions.get(lesson_id)) is not None
        ):
            lesson_status = "in_progress"
        else:
            lesson_status = "pending"
        duration = _number(
            lesson.get("durationSeconds")
            or lesson.get("videoDurationSeconds")
            or lesson.get("duration")
        )
        position = _number(watched_positions.get(lesson_id))
        if position is None:
            position = _number(playback_positions.get(lesson_id))
        watch_percent = (
            min(100, round(position * 100 / duration))
            if duration and position is not None
            else 100 if lesson_status == "completed"
            else None
        )
        lessons.append({
            "id": lesson_id,
            "title": lesson.get("title") or lesson.get("name") or "Lesson",
            "status": lesson_status,
            "completedAt": None,
            "watchPositionSeconds": position,
            "watchedSeconds": learning_by_lesson.get(lesson_id, 0),
            "durationSeconds": duration,
            "watchProgressPercent": watch_percent,
        })
    quiz_attempts = _quiz_details(course_record["attempts"], course)
    submission_details, assignments = _assignment_details(course_record["submissions"], course)
    assigned_ids = {
        str(item.get("_id") or item.get("id"))
        for item in assignments
        if item.get("_id") is not None or item.get("id") is not None
    }
    submitted_ids = {
        str(item.get("assignmentId") or item.get("assignment_id"))
        for item in course_record["submissions"]
        if item.get("assignmentId") or item.get("assignment_id")
    }
    assignment_summary = {
        "totalCount": len(assignments) if assignments else None,
        "submittedCount": len(assigned_ids & submitted_ids),
    } if assignments else None
    progress = course_record["progress"]
    return {
        "enrollmentId": str(_document_id(enrollment) or ""),
        "courseId": course_record["courseId"],
        "courseName": course_record["courseName"],
        "courseThumbnailUrl": (
            course.get("thumbnailUrl")
            or course.get("thumbnail_url")
            or ""
        ),
        "enrolledAt": enrollment.get("createdAt") or enrollment.get("created_at"),
        "status": progress["status"],
        "completionPercent": (
            progress["percentage"]
            if progress["totalCount"] or course_record["course"] is None
            else None
        ),
        "completedActivityCount": progress["completedCount"],
        "totalActivityCount": progress["totalCount"],
        "lessons": lessons,
        "quizAttempts": quiz_attempts,
        "submissions": submission_details,
        "assignmentSummary": assignment_summary,
        "marksSummary": _mark_summary(
            course_record["attempts"],
            course_record["submissions"],
            course,
        ),
    }


def _student_certificates(student_id):
    records = collection("certificates").find(
        _student_query_for_id(student_id)
    ).sort([("issuedAt", -1), ("completedAt", -1)]).limit(500)
    certificates = []
    for certificate in records:
        certificate_id = str(certificate.get("certificateId") or certificate.get("certificate_id") or _document_id(certificate) or "")
        path = f"/admin/reports/progress/certificates/{certificate_id}/file"
        certificates.append({
            "id": str(_document_id(certificate) or certificate_id),
            "certificateId": certificate_id,
            "name": certificate.get("name") or certificate.get("courseName") or "Course completion certificate",
            "courseId": str(certificate.get("courseId") or certificate.get("course_id") or ""),
            "courseName": certificate.get("courseName") or "",
            "issuedAt": (
                certificate.get("issuedAt")
                or certificate.get("issued_at")
                or certificate.get("createdAt")
                or certificate.get("created_at")
            ),
            "viewUrl": path,
            "downloadUrl": f"{path}?download=true",
        })
    return certificates


def _attention_response_records(student_id):
    records = collection("attention_check_responses").find(
        _student_query_for_id(student_id)
    ).sort("presentedAt", -1).limit(2000)
    courses = {}
    responses = []
    for record in records:
        course_id = str(record.get("courseId") or record.get("course_id") or "")
        if course_id not in courses:
            course = _find_course(course_id) if course_id else None
            courses[course_id] = course or {}
        course = courses[course_id]
        lesson_id = str(record.get("lessonId") or record.get("lesson_id") or "")
        lesson = next(
            (
                item for item in _course_lessons(course)
                if str(item.get("_id") or item.get("id") or "") == lesson_id
            ),
            None,
        )
        presented_at = record.get("presentedAt")
        responded_at = record.get("respondedAt")
        elapsed = None
        if _date_value(presented_at) and _date_value(responded_at):
            elapsed = max(
                0,
                round((_date_value(responded_at) - _date_value(presented_at)).total_seconds() * 1000),
            )
        stored_status = str(record.get("status") or "")
        display_status = {
            "pending": "presented",
            "not_answered": "not_responded",
        }.get(stored_status, stored_status)
        responses.append({
            **_json_value(dict(record)),
            "_id": str(_document_id(record) or ""),
            "courseId": {"_id": course_id, "title": course.get("title") or course.get("name") or "Unknown course"},
            "lessonTitle": (lesson or {}).get("title") or (lesson or {}).get("name"),
            "status": display_status,
            "options": [],
            "responseTimeMs": elapsed,
        })
    return responses


class AdminProgressReportSummaryView(APIView):
    permission_classes = [IsAuthenticated, IsMainAdmin]

    def get(self, request):
        try:
            student_count = collection("users").count_documents(_student_query({"filterType": "independent"}))
            return Response({
                "certificateRecordsAvailable": True,
                "totalStudents": student_count,
                "totalCourses": collection("courses").count_documents({}),
                "totalEnrollments": collection("enrollments").count_documents({
                    "status": {"$ne": "cancelled"},
                }),
            })
        except (PyMongoError, RuntimeError):
            logger.exception("Could not load admin learning-report summary.")
            return Response(
                {"message": "The report summary could not be loaded. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )


class AdminStudentProgressListView(APIView):
    permission_classes = [IsAuthenticated, IsMainAdmin]

    def get(self, request):
        serializer = StudentProgressQuerySerializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        try:
            query = _student_query({
                "filterType": "independent",
                "search": values.get("search", ""),
            })
            users = list(
                collection("users")
                .find(query, {"password": 0, "password_hash": 0, "passwordHash": 0})
                .limit(MAX_REPORT_STUDENTS + 1)
            )
            if len(users) > MAX_REPORT_STUDENTS:
                return Response(
                    {"message": "Too many student records to report at once. Narrow the search and try again."},
                    status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                )
            rows = []
            for user in users:
                if _student_type(user) != "independent" or not _match_report_date(
                    user, values.get("dateFrom"), values.get("dateTo")
                ):
                    continue
                summary = _student_list_summary(user)
                row = _student_report_row(user, summary, values.get("courseId"))
                if row is None:
                    continue
                if values["completionStatus"] != "all" and row["completionStatus"] != values["completionStatus"]:
                    continue
                rows.append(row)
            sort_key = {
                "progress": lambda item: item["completionPercent"] or 0,
                "name": lambda item: (item.get("fullName") or "").casefold(),
                "lastActivity": lambda item: _date_sort_value(item.get("lastActivityAt")),
            }[values["sortBy"]]
            rows.sort(key=sort_key, reverse=values["sortOrder"] == "desc")
            if values["sortBy"] == "progress":
                tracked_rows = [item for item in rows if item["completionPercent"] is not None]
                untracked_rows = [item for item in rows if item["completionPercent"] is None]
                rows = tracked_rows + untracked_rows
            page = values["page"]
            page_size = values["pageSize"]
            start = (page - 1) * page_size
            return Response({
                "students": rows[start:start + page_size],
                "total": len(rows),
                "page": page,
                "pageSize": page_size,
            })
        except (PyMongoError, RuntimeError):
            logger.exception("Could not load admin student progress reports.")
            return Response(
                {"message": "Student progress reports could not be loaded. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )


class AdminStudentProgressDetailView(APIView):
    permission_classes = [IsAuthenticated, IsMainAdmin]

    def get(self, request, student_type, student_id):
        if student_type != "independent":
            return Response({"message": "Student report not found."}, status=status.HTTP_404_NOT_FOUND)
        try:
            student = _find_student(student_id)
            if student is None or student.get("role") != "student" or _student_type(student) != "independent":
                return Response({"message": "Student report not found."}, status=status.HTTP_404_NOT_FOUND)
            normalized_id = str(_document_id(student))
            enrollments = list(
                collection("enrollments")
                .find(_student_query_for_id(normalized_id))
                .sort([("createdAt", -1), ("created_at", -1)])
                .limit(500)
            )
            course_records = _student_course_records(normalized_id, enrollments)
            learning_by_lesson = {}
            for activity in collection("learning_activity").find(
                _student_query_for_id(normalized_id)
            ).limit(5000):
                lesson_id = str(activity.get("lessonId") or "")
                seconds = _number(activity.get("seconds")) or 0
                if lesson_id:
                    learning_by_lesson[lesson_id] = learning_by_lesson.get(lesson_id, 0) + seconds
            course_progress = [
                _course_detail_record(record, learning_by_lesson)
                for record in course_records
            ]
            activity_counts = {
                "completed": sum(record["progress"]["completedCount"] for record in course_records),
                "total": sum(record["progress"]["totalCount"] for record in course_records),
            }
            certificates = _student_certificates(normalized_id)
            summary = {
                "enrolledCourses": len(course_records),
                "completedCourses": sum(record["progress"]["status"] == "completed" for record in course_records),
                "inProgressCourses": sum(record["progress"]["status"] == "in-progress" for record in course_records),
                "overallCompletionPercent": (
                    round(activity_counts["completed"] * 100 / activity_counts["total"])
                    if activity_counts["total"] else None
                ),
                "completedActivities": activity_counts["completed"],
                "totalActivities": activity_counts["total"],
                "lastActivityAt": _last_activity_for_student(normalized_id),
            }
            return Response({
                "student": _public_student(student),
                "summary": summary,
                "courseProgress": course_progress,
                "overallPerformance": _combine_mark_summaries(
                    [course.get("marksSummary") for course in course_progress]
                ),
                "certificates": certificates,
                "certificateRecordsAvailable": True,
            })
        except (PyMongoError, RuntimeError):
            logger.exception("Could not load an admin student progress report.")
            return Response(
                {"message": "The student progress report could not be loaded. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )


class AdminStudentDetailsView(APIView):
    permission_classes = [IsAuthenticated, IsMainAdmin]

    def get(self, request, student_id):
        student_type = request.query_params.get("studentType", "").strip()
        if student_type not in {"college", "independent"}:
            return Response(
                {"message": "A valid student type is required."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            student = _find_student(student_id)
            if (
                student is None
                or student.get("role") != "student"
                or _student_type(student) != student_type
            ):
                return Response(
                    {"message": "Student not found."},
                    status=status.HTTP_404_NOT_FOUND,
                )

            normalized_id = str(_document_id(student))
            course_summary = _student_list_summary(student)
            referrals = list(
                collection("referrals")
                .find(_student_query_for_id(normalized_id))
                .limit(500)
            )
            successful_referrals = sum(
                str(referral.get("status", "")).lower() == "completed"
                for referral in referrals
            )

            student_details = _public_student(student)
            student_details["fullName"] = (
                student.get("fullName")
                or student.get("full_name")
                or student.get("name")
                or ""
            )
            student_details["collegeName"] = (
                student.get("collegeName") or student.get("college_name") or ""
            )
            student_details["referralCodeUsed"] = (
                student.get("referralCodeUsed")
                or student.get("referral_code_used")
                or student.get("referralCode")
                or student.get("referral_code")
                or ""
            )

            college_id = student.get("collegeId") or student.get("college_id")
            if college_id and not student_details["collegeName"]:
                college = collection("colleges").find_one({
                    "_id": {"$in": _id_values(college_id)},
                })
                if college:
                    student_details["collegeName"] = (
                        college.get("name")
                        or college.get("collegeName")
                        or college.get("college_name")
                        or ""
                    )

            referral_owner = None
            referral_code = student_details["referralCodeUsed"]
            if referral_code:
                code_record = collection("referral_codes").find_one(
                    {"code": referral_code}
                )
                if code_record:
                    owner_id = (
                        code_record.get("studentId")
                        or code_record.get("student_id")
                        or code_record.get("userId")
                        or code_record.get("user_id")
                    )
                    owner = _find_student(owner_id) if owner_id else None
                    if owner:
                        owner_details = _public_student(owner)
                        referral_owner = {
                            "fullName": owner_details["fullName"],
                            "studentId": owner_details["studentId"],
                            "email": owner_details["email"],
                        }
            student_details["referralCodeOwner"] = referral_owner

            enrolled_courses = course_summary["enrolledCourses"]
            return Response({
                "student": student_details,
                "summary": {
                    "coursesAssigned": enrolled_courses,
                    "coursesEnrolled": enrolled_courses,
                    "coursesCompleted": course_summary["completedCourses"],
                    "studentsReferred": len(referrals),
                    "successfulReferrals": successful_referrals,
                    "pendingReferrals": len(referrals) - successful_referrals,
                },
                "courseProgress": [
                    {
                        "courseId": record["courseId"],
                        "courseName": record["courseName"],
                        "progress": record["progress"],
                    }
                    for record in course_summary["courseRecords"]
                ],
            })
        except (PyMongoError, RuntimeError):
            logger.exception(
                "Could not load admin student details.",
                extra={"student_id": student_id},
            )
            return Response(
                {"message": "Student details could not be loaded. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )


def _course_content_counts(course):
    lessons = _course_lessons(course)
    quizzes = _course_quizzes(course)
    assignments = _course_assignments(course.get("_id"), course)
    video_count = sum(
        1 for lesson in lessons
        if lesson.get("videoUrl") or lesson.get("video_url") or lesson.get("videoPublicId")
    )
    return {
        "lessons": len(lessons),
        "videos": video_count,
        "quizzes": len(quizzes),
        "assignments": len(assignments),
    }, lessons, quizzes, assignments


def _course_updates(course):
    history = course.get("contentUpdateHistory")
    updates = []
    if isinstance(history, list):
        for entry in history[:20]:
            if not isinstance(entry, dict):
                continue
            updates.append({
                "updatedAt": entry.get("updatedAt"),
                "action": entry.get("action") or "updated",
                "added": _json_value(entry.get("added") or []),
            })
    if not updates:
        updated_at = (
            course.get("updated_at")
            or course.get("updatedAt")
            or course.get("created_at")
            or course.get("createdAt")
        )
        updates.append({
            "updatedAt": updated_at,
            "action": "updated",
            "added": [],
            "message": "Content-level update history was not recorded for this course.",
        })
    return updates


def _course_analytics(course, valid_student_ids):
    course_id = _document_id(course)
    content_counts, lessons, quizzes, assignments = _course_content_counts(course)
    enrollments = list(
        collection("enrollments")
        .find(_course_query_for_id(course_id))
        .limit(MAX_REPORT_ENROLLMENTS)
    )
    enrollment_by_student = {}
    for enrollment in enrollments:
        if str(enrollment.get("status", "")).lower() == "cancelled":
            continue
        student_id = _enrollment_student_id(enrollment)
        if student_id is None:
            continue
        if isinstance(student_id, dict):
            student_id = student_id.get("_id") or student_id.get("id")
        if student_id is None or str(student_id) not in valid_student_ids:
            continue
        key = str(student_id)
        current = enrollment_by_student.get(key)
        if current is None or _date_sort_value(
            enrollment.get("updatedAt") or enrollment.get("createdAt")
        ) > _date_sort_value(current.get("updatedAt") or current.get("createdAt")):
            enrollment_by_student[key] = enrollment
    course_records = [
        {
            "enrollment": enrollment,
            **_course_progress_data(course, enrollment, student_id),
        }
        for student_id, enrollment in enrollment_by_student.items()
    ]
    total_enrolled = len(course_records)
    completed = sum(record["progress"]["status"] == "completed" for record in course_records)
    in_progress = sum(record["progress"]["status"] == "in-progress" for record in course_records)
    not_started = max(0, total_enrolled - completed - in_progress)
    tracked = [record["progress"]["percentage"] for record in course_records if record["progress"]["totalCount"]]
    completion_percent = round(sum(
        record["progress"]["completedCount"] for record in course_records
    ) * 100 / sum(
        record["progress"]["totalCount"] for record in course_records
    )) if tracked else None

    lesson_progress = []
    for lesson in lessons:
        lesson_id = str(lesson.get("_id") or lesson.get("id") or "")
        completed_count = 0
        started_count = 0
        for record in course_records:
            enrollment = record["enrollment"]
            completed_ids = {str(value) for value in enrollment.get("completedLessonIds", []) or []}
            started_ids = {str(value) for value in enrollment.get("startedLessonIds", []) or []}
            if lesson_id in completed_ids:
                completed_count += 1
            elif lesson_id in started_ids:
                started_count += 1
        lesson_progress.append({
            "id": lesson_id,
            "title": lesson.get("title") or lesson.get("name") or "Lesson",
            "completedStudents": completed_count,
            "inProgressStudents": started_count,
            "notStartedStudents": max(0, total_enrolled - completed_count - started_count),
            "completionPercent": round(completed_count * 100 / total_enrolled) if total_enrolled else None,
        })

    all_attempts = [attempt for record in course_records for attempt in record["attempts"]]
    submitted_attempts = [attempt for attempt in all_attempts if attempt.get("status") == "submitted"]
    scored_attempts = [
        attempt for attempt in submitted_attempts
        if _number(attempt.get("scorePercentage")) is not None
    ]
    quiz_scores = [_number(item.get("scorePercentage")) for item in scored_attempts]
    quiz_scores = [value for value in quiz_scores if value is not None]
    quiz_performance = {
        "attemptCount": len(all_attempts),
        "scoredAttemptCount": len(scored_attempts),
        "averageScore": round(sum(quiz_scores) / len(quiz_scores), 1) if quiz_scores else None,
        "passRate": (
            round(sum(item.get("passed") is True for item in submitted_attempts) * 100 / len(submitted_attempts))
            if submitted_attempts else None
        ),
        "byQuiz": [],
    }
    for quiz in quizzes:
        quiz_id = str(quiz.get("_id") or quiz.get("id") or "")
        quiz_records = [
            item for item in all_attempts
            if str(item.get("quizId") or item.get("quiz_id") or "") == quiz_id
        ]
        scores = [
            _number(item.get("scorePercentage"))
            for item in quiz_records
            if _number(item.get("scorePercentage")) is not None
        ]
        submitted = [item for item in quiz_records if item.get("status") == "submitted"]
        quiz_performance["byQuiz"].append({
            "quizId": quiz_id,
            "quizName": quiz.get("title") or quiz.get("name") or "Quiz",
            "attemptCount": len(quiz_records),
            "averageScore": round(sum(scores) / len(scores), 1) if scores else None,
            "passRate": (
                round(sum(item.get("passed") is True for item in submitted) * 100 / len(submitted))
                if submitted else None
            ),
        })

    all_submissions = [submission for record in course_records for submission in record["submissions"]]
    unique_submissions = {}
    for submission in all_submissions:
        key = str(_document_id(submission) or (
            _enrollment_student_id(submission),
            submission.get("assignmentId") or submission.get("assignment_id"),
            submission.get("submittedAt") or submission.get("createdAt"),
        ))
        unique_submissions[key] = submission
    submission_values = list(unique_submissions.values())
    assignment_maximums = {
        str(item.get("_id") or item.get("id")): _number(
            item.get("points", item.get("maximumMarks", item.get("maximum_marks")))
        )
        for item in assignments
        if item.get("_id") is not None or item.get("id") is not None
    }
    submission_scores = []
    for submission in submission_values:
        marks = _number(submission.get("finalMarks"))
        if marks is None:
            marks = _number(submission.get("marksObtained"))
        maximum = _number(submission.get("maximumMarks"))
        if maximum is None:
            maximum = assignment_maximums.get(
                str(submission.get("assignmentId") or submission.get("assignment_id"))
            )
        if marks is not None and maximum is not None and maximum > 0:
            submission_scores.append((marks, maximum))
    assignment_performance = {
        "available": bool(assignments),
        "assignmentCount": len(assignments),
        "submissionCount": len(submission_values),
        "markedSubmissionCount": len(submission_scores),
        "averageMarks": (
            round(sum(marks for marks, _ in submission_scores) / len(submission_scores), 1)
            if submission_scores else None
        ),
        "averagePercentage": (
            round(sum(marks * 100 / maximum for marks, maximum in submission_scores) / len(submission_scores), 1)
            if submission_scores else None
        ),
    }

    lesson_ids = [str(lesson.get("_id") or lesson.get("id")) for lesson in lessons if lesson.get("_id") or lesson.get("id")]
    active_students = set()
    latest_activity = None
    learning_seconds = 0
    cutoff = datetime.now(timezone.utc) - timedelta(days=30)
    if lesson_ids:
        for activity in collection("learning_activity").find(
            {"lessonId": {"$in": lesson_ids}}
        ).limit(20000):
            learning_seconds += _number(activity.get("seconds")) or 0
            activity_at = activity.get("updatedAt") or activity.get("createdAt")
            if activity_at and (
                latest_activity is None or _date_sort_value(activity_at) > _date_sort_value(latest_activity)
            ):
                latest_activity = activity_at
            if _date_value(activity_at) and _date_value(activity_at) >= cutoff:
                student_id = activity.get("studentId") or activity.get("student_id")
                if student_id is not None:
                    active_students.add(str(student_id))

    return {
        "courseId": str(course_id),
        "courseName": course.get("title") or course.get("name") or "Course",
        "status": course.get("status") or ("published" if course.get("published") or course.get("isPublished") else "draft"),
        "enrolledStudents": total_enrolled,
        "completedStudents": completed,
        "inProgressStudents": in_progress,
        "notStartedStudents": not_started,
        "completionPercent": completion_percent,
        "contentCounts": content_counts,
        "lessonProgress": lesson_progress,
        "quizPerformance": quiz_performance,
        "assignmentPerformance": assignment_performance,
        "engagement": {
            "activeStudentsLast30Days": len(active_students),
            "learningSecondsRecorded": int(learning_seconds),
            "lastActivityAt": latest_activity,
        },
        "updatedAt": (
            course.get("updated_at")
            or course.get("updatedAt")
            or course.get("created_at")
            or course.get("createdAt")
        ),
        "updates": _course_updates(course),
    }


class AdminCourseAnalyticsView(APIView):
    permission_classes = [IsAuthenticated, IsMainAdmin]

    def get(self, request):
        try:
            courses = list(collection("courses").find().limit(2000))
            students = list(
                collection("users")
                .find({"role": "student"}, {"_id": 1})
                .limit(MAX_REPORT_ENROLLMENTS + 1)
            )
            if len(students) > MAX_REPORT_ENROLLMENTS:
                return Response(
                    {"message": "Too many student records to calculate course analytics safely."},
                    status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                )
            valid_student_ids = {
                str(_document_id(student))
                for student in students
                if _document_id(student) is not None
            }
            reports = [_course_analytics(course, valid_student_ids) for course in courses]
            reports.sort(key=lambda item: item["courseName"].casefold())
            return Response({
                "courses": reports,
                "total": len(reports),
                "updatedHistoryAvailable": any(
                    course.get("contentUpdateHistory") for course in courses
                ),
            })
        except (PyMongoError, RuntimeError):
            logger.exception("Could not load course analytics.")
            return Response(
                {"message": "Course analytics could not be loaded. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )


class AdminVideoAttentionResponseView(APIView):
    permission_classes = [IsAuthenticated, IsMainAdmin]

    def get(self, request):
        student_id = request.query_params.get("studentId", "").strip()
        student_type = request.query_params.get("studentType", "").strip()
        if not student_id or student_type != "independent":
            return Response({"message": "A valid Hustler student is required."}, status=status.HTTP_400_BAD_REQUEST)
        try:
            student = _find_student(student_id)
            if student is None or student.get("role") != "student" or _student_type(student) != "independent":
                return Response({"message": "Student report not found."}, status=status.HTTP_404_NOT_FOUND)
            return Response({"responses": _attention_response_records(str(_document_id(student)))})
        except (PyMongoError, RuntimeError):
            logger.exception("Could not load student video attention responses.")
            return Response(
                {"message": "Video attention responses could not be loaded. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )


class AdminReportCertificateFileView(APIView):
    permission_classes = [IsAuthenticated, IsMainAdmin]

    def get(self, request, certificate_id):
        try:
            query = {
                "$or": [
                    {"certificateId": certificate_id},
                    {"certificate_id": certificate_id},
                    *[
                        {"_id": candidate}
                        for candidate in _id_values(certificate_id)
                    ],
                ]
            }
            certificate = collection("certificates").find_one(query)
            if certificate is None:
                return Response({"message": "Certificate not found."}, status=status.HTTP_404_NOT_FOUND)
            media_url = certificate.get("secureUrl") or certificate.get("fileUrl") or certificate.get("file_url")
            if media_url:
                if not is_cloudinary_delivery_url(media_url):
                    return Response({"message": "Certificate file is unavailable."}, status=status.HTTP_404_NOT_FOUND)
                try:
                    signed_url = create_signed_raw_download_url(
                        media_url,
                        certificate.get("filePublicId")
                        or certificate.get("publicId")
                        or certificate.get("public_id"),
                        certificate.get("fileFormat")
                        or certificate.get("format")
                        or "pdf",
                        certificate.get("fileResourceType")
                        or certificate.get("resourceType")
                        or certificate.get("resource_type")
                        or "raw",
                    )
                    cloudinary_file = urllib.request.urlopen(signed_url, timeout=30)
                except CloudinaryConfigurationError:
                    logger.error("Cloudinary certificate delivery is not configured.")
                    return Response(
                        {"message": "Certificate delivery is temporarily unavailable."},
                        status=status.HTTP_503_SERVICE_UNAVAILABLE,
                    )
                except MediaValidationError:
                    return Response({"message": "Certificate file is unavailable."}, status=status.HTTP_404_NOT_FOUND)
                except urllib.error.HTTPError as exc:
                    logger.warning("Cloudinary rejected an Admin certificate request (HTTP %s).", exc.code)
                    return Response(
                        {"message": "The certificate could not be retrieved from storage."},
                        status=status.HTTP_502_BAD_GATEWAY,
                    )
                except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
                    logger.warning("Cloudinary Admin certificate delivery failed (error type %s).", type(exc).__name__)
                    return Response(
                        {"message": "The certificate could not be retrieved from storage."},
                        status=status.HTTP_502_BAD_GATEWAY,
                    )
                response = FileResponse(
                    cloudinary_file,
                    as_attachment=request.query_params.get("download") == "true",
                    filename=Path(f"certificate-{certificate.get('certificateId') or certificate_id}.pdf").name,
                    content_type="application/pdf",
                )
                response["Cache-Control"] = "private, no-store"
                response["X-Content-Type-Options"] = "nosniff"
                return response
            file_id = certificate.get("fileId") or certificate.get("file_id")
            try:
                gridfs_id = ObjectId(str(file_id))
            except (InvalidId, TypeError):
                gridfs_id = None
            if gridfs_id is not None:
                stream = GridFSBucket(get_database()).open_download_stream(gridfs_id)
                return FileResponse(
                    stream,
                    as_attachment=request.query_params.get("download") == "true",
                    filename=Path(f"certificate-{certificate.get('certificateId') or certificate_id}.pdf").name,
                    content_type="application/pdf",
                )
            if certificate.get("renderVersion") == 1:
                try:
                    pdf_bytes = render_certificate_pdf(certificate)
                except CertificateRenderError:
                    logger.exception("Could not render a certificate from an admin progress report.")
                    return Response(
                        {"message": "The certificate could not be rendered. Please try again."},
                        status=status.HTTP_503_SERVICE_UNAVAILABLE,
                    )
                response = HttpResponse(pdf_bytes, content_type="application/pdf")
                disposition = "attachment" if request.query_params.get("download") == "true" else "inline"
                response["Content-Disposition"] = f'{disposition}; filename="certificate-{certificate_id}.pdf"'
                return response
            return Response({"message": "Certificate file is unavailable."}, status=status.HTTP_404_NOT_FOUND)
        except NoFile:
            return Response({"message": "Certificate file is unavailable."}, status=status.HTTP_404_NOT_FOUND)
        except (PyMongoError, RuntimeError):
            logger.exception("Could not retrieve a certificate from an admin progress report.")
            return Response(
                {"message": "The certificate could not be retrieved. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
