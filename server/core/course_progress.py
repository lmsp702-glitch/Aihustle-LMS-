import math


def assignment_submission_is_passed(submission):
    review_status = str(submission.get("reviewStatus") or "").strip().lower()
    if review_status != "approved":
        return False
    if str(submission.get("status") or "").strip().lower() in {"rejected", "failed"}:
        return False
    if submission.get("passed") is False:
        return False

    academic_status = str(submission.get("academicStatus") or "").strip().lower()
    if academic_status and academic_status != "passed":
        return False
    if submission.get("passed") is not True and academic_status != "passed":
        return False

    marks = submission.get("finalMarks", submission.get("marksObtained"))
    passing_marks = submission.get("passingMarks", submission.get("passing_marks"))
    if marks is not None and passing_marks is not None:
        try:
            marks = float(marks)
            passing_marks = float(passing_marks)
        except (TypeError, ValueError):
            return False
        if (
            not math.isfinite(marks)
            or not math.isfinite(passing_marks)
            or marks < 0
            or passing_marks <= 0
            or marks < passing_marks
        ):
            return False
    return True


def calculate_course_progress(activities, enrollment, quiz_attempts, assignment_submissions):
    enrollment = enrollment if isinstance(enrollment, dict) else {}
    quiz_attempts = quiz_attempts if isinstance(quiz_attempts, list) else []
    assignment_submissions = assignment_submissions if isinstance(assignment_submissions, list) else []
    completed_lesson_ids = {
        str(value)
        for value in enrollment.get("completedLessonIds", [])
        if value is not None
    } if isinstance(enrollment.get("completedLessonIds"), (list, tuple, set)) else set()
    started_lesson_ids = {
        str(value)
        for value in enrollment.get("startedLessonIds", [])
        if value is not None
    } if isinstance(enrollment.get("startedLessonIds"), (list, tuple, set)) else set()

    def completed(activity):
        activity_id = str(activity.get("id", ""))
        activity_type = activity.get("type")
        if activity_type == "video-lesson":
            return activity_id in completed_lesson_ids
        if activity_type == "quiz":
            return any(
                str(attempt.get("quizId") or attempt.get("quiz_id") or "") == activity_id
                and attempt.get("status") == "submitted"
                and attempt.get("passed") is True
                for attempt in quiz_attempts
                if isinstance(attempt, dict)
            )
        if activity_type == "assignment":
            return any(
                str(submission.get("assignmentId") or submission.get("assignment_id") or "") == activity_id
                and assignment_submission_is_passed(submission)
                for submission in assignment_submissions
                if isinstance(submission, dict)
            )
        return False

    total_count = len(activities)
    completed_count = sum(1 for activity in activities if completed(activity))
    has_started_video = any(
        activity.get("type") == "video-lesson"
        and str(activity.get("id", "")) in started_lesson_ids | completed_lesson_ids
        for activity in activities
    )
    has_started_quiz = any(
        attempt.get("status") in {"started", "submitted"}
        for attempt in quiz_attempts
        if isinstance(attempt, dict)
    )
    has_started_assignment = bool(assignment_submissions)
    has_started = completed_count > 0 or has_started_video or has_started_quiz or has_started_assignment
    status = (
        "completed"
        if total_count and completed_count == total_count
        else "in-progress" if has_started else "not-started"
    )

    return {
        "completedCount": completed_count,
        "totalCount": total_count,
        "percentage": int(completed_count * 100 / total_count + 0.5) if total_count else 0,
        "status": status,
    }
