from io import BytesIO
from datetime import datetime, timezone
from unittest.mock import Mock, patch

import jwt
from bson import ObjectId
from django.conf import settings
from django.test import SimpleTestCase
from rest_framework.test import APIClient

from admin_api.directory_views import _content_update_history
from student_api.views import _public_course


class FakeCursor:
    def __init__(self, documents):
        self.documents = list(documents)

    def sort(self, fields, direction=None):
        if isinstance(fields, str):
            fields = [(fields, direction or 1)]
        for field, order in reversed(fields):
            self.documents.sort(
                key=lambda item: item.get(field) or datetime.min.replace(tzinfo=timezone.utc),
                reverse=order < 0,
            )
        return self

    def limit(self, count):
        self.documents = self.documents[:count]
        return self

    def __iter__(self):
        return iter(self.documents)


class FakeCollection:
    def __init__(self, documents=()):
        self.documents = list(documents)

    def find(self, query=None, projection=None):
        return FakeCursor(self.documents)

    def find_one(self, query=None, projection=None):
        return self.documents[0] if self.documents else None

    def count_documents(self, query=None):
        return len(self.documents)


class AdminProgressReportApiTests(SimpleTestCase):
    def setUp(self):
        self.client = APIClient()
        self.admin_id = ObjectId()
        self.student_id = ObjectId()
        self.course_id = ObjectId()
        self.quiz_id = "quiz-intro"
        self.lesson_id = "lesson-intro"
        self.assignment_id = "assignment-intro"
        self.student = {
            "_id": self.student_id,
            "role": "student",
            "studentType": "independent",
            "accountType": "hustler",
            "name": "Test Hustler",
            "fullName": "Test Hustler",
            "email": "hustler@example.test",
            "status": "active",
            "created_at": datetime(2025, 1, 1, tzinfo=timezone.utc),
        }
        self.course = {
            "_id": self.course_id,
            "title": "Learning Fundamentals",
            "status": "published",
            "updated_at": datetime(2025, 1, 3, tzinfo=timezone.utc),
            "contentUpdateHistory": [{
                "updatedAt": datetime(2025, 1, 3, tzinfo=timezone.utc),
                "action": "updated",
                "added": [{"id": "lesson-intro", "type": "video", "title": "Introduction"}],
            }],
            "modules": [{
                "videoLessons": [{
                    "_id": self.lesson_id,
                    "title": "Introduction",
                    "videoUrl": "https://example.test/lesson.mp4",
                    "durationSeconds": 120,
                }],
                "contentItems": [{
                    "type": "quiz",
                    "quiz": {
                        "_id": self.quiz_id,
                        "title": "Introduction quiz",
                        "questions": [{"_id": "question-1", "question": "Question"}],
                    },
                }],
                "assignments": [{
                    "_id": self.assignment_id,
                    "title": "First assignment",
                    "points": 10,
                    "passingMarks": 5,
                }],
            }],
        }
        self.enrollment = {
            "_id": ObjectId(),
            "studentId": str(self.student_id),
            "courseId": str(self.course_id),
            "status": "in-progress",
            "createdAt": datetime(2025, 1, 2, tzinfo=timezone.utc),
            "updatedAt": datetime(2025, 1, 4, tzinfo=timezone.utc),
            "completedLessonIds": [self.lesson_id],
            "startedLessonIds": [self.lesson_id],
            "lessonWatchedPositions": {self.lesson_id: 120},
            "lessonPlaybackPositions": {self.lesson_id: 120},
        }
        self.quiz_attempt = {
            "_id": ObjectId(),
            "studentId": str(self.student_id),
            "courseId": str(self.course_id),
            "quizId": self.quiz_id,
            "quizName": "Introduction quiz",
            "status": "submitted",
            "passed": True,
            "scorePercentage": 90,
            "correctAnswers": 1,
            "earnedPoints": 9,
            "totalPoints": 10,
            "questions": [{"_id": "question-1", "question": "Question", "options": ["A", "B"]}],
            "answers": [{"questionId": "question-1", "selectedOptionIndices": [0], "correctOptionIndices": [0]}],
            "submittedAt": datetime(2025, 1, 5, tzinfo=timezone.utc),
        }
        self.submission = {
            "_id": ObjectId(),
            "studentId": str(self.student_id),
            "courseId": str(self.course_id),
            "assignmentId": self.assignment_id,
            "reviewStatus": "approved",
            "passed": True,
            "finalMarks": 8,
            "submittedAt": datetime(2025, 1, 6, tzinfo=timezone.utc),
        }
        self.auth_admin = {
            "_id": self.admin_id,
            "role": "main_admin",
            "email": "admin@example.test",
            "name": "Report Test Admin",
            "is_active": True,
            "status": "active",
        }
        token = jwt.encode(
            {"sub": str(self.admin_id), "role": "main_admin", "type": "access"},
            settings.SECRET_KEY,
            algorithm="HS256",
        )
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")
        self.collections = {
            "users": FakeCollection([self.student]),
            "courses": FakeCollection([self.course]),
            "enrollments": FakeCollection([self.enrollment]),
            "quiz_attempts": FakeCollection([self.quiz_attempt]),
            "submissions": FakeCollection([self.submission]),
            "assignment_submissions": FakeCollection(),
            "assignments": FakeCollection(),
            "learning_activity": FakeCollection(),
            "attention_check_responses": FakeCollection(),
            "certificates": FakeCollection(),
        }

    def _get(self, path):
        with (
            patch(
                "authentication.jwt.collection",
                return_value=FakeCollection([self.auth_admin]),
            ),
            patch(
                "admin_api.report_views.collection",
                side_effect=lambda name: self.collections[name],
            ),
        ):
            return self.client.get(path)

    def test_student_list_filters_and_computes_enrollment_progress(self):
        response = self._get(
            "/api/admin/reports/progress/students"
            "?completionStatus=completed&courseId="
            + str(self.course_id)
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["total"], 1)
        report_student = response.json()["students"][0]
        self.assertEqual(report_student["enrolledCourses"], 1)
        self.assertEqual(report_student["completionPercent"], 100)
        self.assertEqual(report_student["completionStatus"], "completed")

    def test_individual_report_includes_lessons_quizzes_and_assignment_marks(self):
        response = self._get(
            f"/api/admin/reports/progress/independent/{self.student_id}"
        )

        self.assertEqual(response.status_code, 200)
        report = response.json()
        self.assertEqual(report["summary"]["completedCourses"], 1)
        self.assertEqual(report["summary"]["overallCompletionPercent"], 100)
        course = report["courseProgress"][0]
        self.assertEqual(course["lessons"][0]["watchProgressPercent"], 100)
        self.assertEqual(course["quizAttempts"][0]["scorePercentage"], 90)
        self.assertEqual(course["submissions"][0]["marksObtained"], 8)
        self.assertEqual(course["submissions"][0]["maximumMarks"], 10)
        self.assertEqual(report["overallPerformance"]["marksObtained"], 17)
        self.assertEqual(report["overallPerformance"]["maximumMarks"], 20)

    def test_report_includes_question_results_and_unsubmitted_assignments(self):
        self.course["thumbnailUrl"] = "https://example.test/course.png"
        self.collections["submissions"] = FakeCollection()
        response = self._get(
            f"/api/admin/reports/progress/independent/{self.student_id}"
        )

        self.assertEqual(response.status_code, 200)
        course = response.json()["courseProgress"][0]
        self.assertEqual(course["courseThumbnailUrl"], "https://example.test/course.png")
        self.assertEqual(course["quizAttempts"][0]["questionResults"][0]["isCorrect"], True)
        self.assertEqual(course["quizAttempts"][0]["questionResults"][0]["marksObtained"], 1)
        self.assertEqual(course["submissions"][0]["assignmentName"], "First assignment")
        self.assertTrue(course["submissions"][0]["noSubmission"])

    def test_video_attention_responses_are_scoped_to_selected_student(self):
        stored_responses = [{
            "_id": "response-1",
            "courseId": {"_id": str(self.course_id)},
            "lessonId": self.lesson_id,
            "status": "answered",
            "selectedOptionIndices": [1],
        }]
        with patch(
            "admin_api.report_views._attention_response_records",
            return_value=stored_responses,
        ) as load_responses:
            response = self._get(
                "/api/admin/video-attention-responses"
                f"?studentId={self.student_id}&studentType=independent"
            )

        self.assertEqual(response.status_code, 200)
        load_responses.assert_called_once_with(str(self.student_id))
        self.assertEqual(response.json()["responses"], stored_responses)

    def test_admin_can_download_submission_from_assignment_submissions_collection(self):
        file_id = ObjectId()
        submission = {
            "_id": ObjectId(),
            "studentId": str(self.student_id),
            "courseId": str(self.course_id),
            "assignmentId": self.assignment_id,
            "fileId": file_id,
            "fileName": "submission.docx",
            "fileType": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        }
        self.collections["submissions"] = FakeCollection()
        self.collections["assignment_submissions"] = FakeCollection([submission])
        file_store = Mock()
        file_store.open_download_stream.return_value = BytesIO(b"docx content")

        with (
            patch(
                "authentication.jwt.collection",
                return_value=FakeCollection([self.auth_admin]),
            ),
            patch(
                "admin_api.assignment_review_views.collection",
                side_effect=lambda name: self.collections[name],
            ),
            patch(
                "admin_api.assignment_review_views._student_for_submission",
                return_value=self.student,
            ),
            patch(
                "admin_api.assignment_review_views.GridFSBucket",
                return_value=file_store,
            ),
            patch("admin_api.assignment_review_views.get_database"),
        ):
            response = self.client.get(
                f"/api/admin/assignment-reviews/{submission['_id']}/file"
            )

        self.assertEqual(response.status_code, 200)
        self.assertIn("submission.docx", response["Content-Disposition"])
        file_store.open_download_stream.assert_called_once_with(file_id)

    def test_admin_can_stream_cloudinary_assignment_files(self):
        file_url = "https://res.cloudinary.com/test-cloud/raw/upload/submission.pdf"
        submission = {
            "_id": ObjectId(),
            "studentId": str(self.student_id),
            "courseId": str(self.course_id),
            "fileUrl": file_url,
            "fileName": "submission.pdf",
            "fileType": "application/pdf",
            "filePublicId": "aihustle-lms/assignment_submission/submission",
            "fileFormat": "pdf",
            "fileResourceType": "raw",
        }
        self.collections["submissions"] = FakeCollection([submission])
        cloudinary_file = BytesIO(b"%PDF-submission")
        cloudinary_file.headers = Mock()
        with (
            patch(
                "authentication.jwt.collection",
                return_value=FakeCollection([self.auth_admin]),
            ),
            patch(
                "admin_api.assignment_review_views.collection",
                side_effect=lambda name: self.collections[name],
            ),
            patch(
                "admin_api.assignment_review_views._student_for_submission",
                return_value=self.student,
            ),
            patch("admin_api.assignment_review_views.is_cloudinary_delivery_url", return_value=True),
            patch(
                "admin_api.assignment_review_views.create_signed_raw_download_url",
                return_value="https://res.cloudinary.com/test-cloud/raw/upload/signed.pdf",
            ) as sign_download,
            patch(
                "admin_api.assignment_review_views.urllib.request.urlopen",
                return_value=cloudinary_file,
            ) as open_file,
        ):
            response = self.client.get(f"/api/admin/assignment-reviews/{submission['_id']}/file")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Content-Type"], "application/pdf")
        self.assertIn("submission.pdf", response["Content-Disposition"])
        self.assertEqual(b"".join(response.streaming_content), b"%PDF-submission")
        open_file.assert_called_once_with(
            "https://res.cloudinary.com/test-cloud/raw/upload/signed.pdf",
            timeout=30,
        )
        sign_download.assert_called_once_with(
            file_url,
            "aihustle-lms/assignment_submission/submission",
            "pdf",
            "raw",
        )

    def test_admin_can_view_and_download_an_issued_certificate(self):
        certificate = {
            "_id": ObjectId(),
            "certificateId": "AH-CERT123",
            "studentId": str(self.student_id),
            "courseId": str(self.course_id),
            "courseName": "Learning Fundamentals",
            "issuedAt": datetime(2025, 1, 7, tzinfo=timezone.utc),
            "renderVersion": 1,
        }
        self.collections["certificates"] = FakeCollection([certificate])
        with patch(
            "admin_api.report_views.render_certificate_pdf",
            return_value=b"%PDF-test",
        ) as render_pdf:
            view_response = self._get(
                "/api/admin/reports/progress/certificates/AH-CERT123/file"
            )
            download_response = self._get(
                "/api/admin/reports/progress/certificates/AH-CERT123/file?download=true"
            )

        self.assertEqual(view_response.status_code, 200)
        self.assertIn("inline", view_response["Content-Disposition"])
        self.assertEqual(download_response.status_code, 200)
        self.assertIn("attachment", download_response["Content-Disposition"])
        render_pdf.assert_called()

    def test_admin_can_stream_cloudinary_certificates(self):
        file_url = "https://res.cloudinary.com/test-cloud/raw/upload/certificate.pdf"
        certificate = {
            "_id": ObjectId(),
            "certificateId": "AH-CERT123",
            "studentId": str(self.student_id),
            "courseId": str(self.course_id),
            "secureUrl": file_url,
            "filePublicId": "aihustle-lms/certificate/certificate",
            "fileFormat": "pdf",
            "fileResourceType": "raw",
        }
        self.collections["certificates"] = FakeCollection([certificate])
        cloudinary_files = [BytesIO(b"%PDF-certificate") for _ in range(2)]
        with (
            patch("admin_api.report_views.is_cloudinary_delivery_url", return_value=True),
            patch(
                "admin_api.report_views.create_signed_raw_download_url",
                return_value="https://res.cloudinary.com/test-cloud/raw/upload/signed.pdf",
            ) as sign_download,
            patch(
                "admin_api.report_views.urllib.request.urlopen",
                side_effect=cloudinary_files,
            ) as open_file,
        ):
            view_response = self._get(
                "/api/admin/reports/progress/certificates/AH-CERT123/file"
            )
            download_response = self._get(
                "/api/admin/reports/progress/certificates/AH-CERT123/file?download=true"
            )

        self.assertEqual(view_response.status_code, 200)
        self.assertIn("inline", view_response["Content-Disposition"])
        self.assertEqual(b"".join(view_response.streaming_content), b"%PDF-certificate")
        self.assertEqual(download_response.status_code, 200)
        self.assertIn("attachment", download_response["Content-Disposition"])
        self.assertEqual(b"".join(download_response.streaming_content), b"%PDF-certificate")
        self.assertEqual(open_file.call_count, 2)
        self.assertEqual(sign_download.call_count, 2)

    def test_course_analytics_aggregates_enrollment_and_assessment_results(self):
        orphan_enrollment = {
            "studentId": "removed-user",
            "courseId": str(self.course_id),
            "status": "in-progress",
        }
        self.collections["enrollments"] = FakeCollection([
            self.enrollment,
            orphan_enrollment,
        ])
        response = self._get("/api/admin/reports/progress/courses")

        self.assertEqual(response.status_code, 200)
        course = response.json()["courses"][0]
        self.assertEqual(course["enrolledStudents"], 1)
        self.assertEqual(course["completedStudents"], 1)
        self.assertEqual(course["completionPercent"], 100)
        self.assertEqual(course["quizPerformance"]["averageScore"], 90)
        self.assertEqual(course["assignmentPerformance"]["markedSubmissionCount"], 1)
        self.assertEqual(course["updates"][0]["added"][0]["title"], "Introduction")

    def test_course_update_history_records_new_content_only(self):
        previous = {
            "modules": [{
                "videoLessons": [{"_id": "video-1", "title": "Existing video"}],
            }],
            "contentUpdateHistory": [{
                "updatedAt": datetime(2025, 1, 1, tzinfo=timezone.utc),
                "action": "created",
                "added": [],
            }],
        }
        updated = {
            "modules": [{
                "videoLessons": [
                    {"_id": "video-1", "title": "Existing video"},
                    {"_id": "video-2", "title": "New video"},
                ],
                "contentItems": [{
                    "type": "quiz",
                    "quiz": {"_id": "quiz-1", "title": "New quiz"},
                }],
            }],
        }
        now = datetime(2025, 1, 2, tzinfo=timezone.utc)

        history = _content_update_history(previous, updated, now)

        self.assertEqual(len(history), 2)
        self.assertEqual(
            {(item["type"], item["title"]) for item in history[0]["added"]},
            {("video", "New video"), ("quiz", "New quiz")},
        )

    def test_student_course_payload_does_not_expose_admin_update_history(self):
        public_course = _public_course({
            "_id": self.course_id,
            "title": "Learning Fundamentals",
            "contentUpdateHistory": [{"action": "updated", "added": [{"title": "Internal record"}]}],
        })

        self.assertNotIn("contentUpdateHistory", public_course)

    def test_missing_activity_data_is_reported_as_untracked(self):
        self.course["modules"] = []
        self.enrollment["completedLessonIds"] = []
        self.enrollment["startedLessonIds"] = []
        self.collections["quiz_attempts"] = FakeCollection()
        self.collections["submissions"] = FakeCollection()
        response = self._get(
            f"/api/admin/reports/progress/independent/{self.student_id}"
        )

        self.assertEqual(response.status_code, 200)
        report = response.json()
        self.assertIsNone(report["summary"]["overallCompletionPercent"])
        self.assertIsNone(report["courseProgress"][0]["completionPercent"])
