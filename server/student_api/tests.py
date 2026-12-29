import io
import uuid
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import jwt
from bson import ObjectId
from core.cloudinary_storage import CloudinaryStorageError
from django.conf import settings
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import SimpleTestCase, override_settings
from PIL import Image
from pymongo.errors import DuplicateKeyError, PyMongoError
from rest_framework.test import APIClient


def _minimal_pdf_bytes():
    pdf = bytearray(b"%PDF-1.4\n")
    offsets = []
    objects = [
        b"1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
        b"2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
        b"3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << >> >>\nendobj\n",
        b"4 0 obj\n<< /Length 0 >>\nstream\nendstream\nendobj\n",
    ]
    for document in objects:
        offsets.append(len(pdf))
        pdf.extend(document)
    xref_offset = len(pdf)
    pdf.extend(f"xref\n0 {len(objects) + 1}\n".encode())
    pdf.extend(b"0000000000 65535 f \n")
    for offset in offsets:
        pdf.extend(f"{offset:010d} 00000 n \n".encode())
    pdf.extend(
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\n"
        f"startxref\n{xref_offset}\n%%EOF\n".encode()
    )
    return bytes(pdf)


class StudentApiTests(SimpleTestCase):
    def setUp(self):
        self.client = APIClient()
        self.user_id = ObjectId()
        self.user_document = {
            "_id": self.user_id,
            "email": "learner@example.com",
            "name": "External Learner",
            "role": "student",
            "accountType": "hustler",
            "status": "approved",
            "approvalStatus": "approved",
            "is_active": True,
        }
        token = jwt.encode(
            {"sub": str(self.user_id), "role": "student", "type": "access"},
            settings.SECRET_KEY,
            algorithm="HS256",
        )
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")
        self.auth_users = MagicMock()
        self.auth_users.find_one.return_value = self.user_document
        self.collections = {}

    def _collection(self, name):
        if name not in self.collections:
            collection = MagicMock()
            cursor = MagicMock()
            cursor.limit.return_value = []
            cursor.sort.return_value = cursor
            collection.find.return_value = cursor
            collection.find_one.return_value = None
            if name == "quiz_attempt_policies":
                documents = {}

                def find_one(query):
                    document = documents.get(query.get("_id"))
                    return dict(document) if document is not None else None

                def find_one_and_update(query, update, **kwargs):
                    policy_id = query.get("_id")
                    document = documents.get(policy_id)
                    if document is None and kwargs.get("upsert"):
                        document = dict(update.get("$setOnInsert", {}))
                        documents[policy_id] = document
                        return dict(document)
                    if document is None:
                        return None
                    for field, expected in query.items():
                        if field == "_id":
                            continue
                        actual = document.get(field)
                        if isinstance(expected, dict):
                            if "$lt" in expected and not actual < expected["$lt"]:
                                return None
                            if "$ne" in expected and actual == expected["$ne"]:
                                return None
                        elif actual != expected:
                            return None
                    for field, value in update.get("$set", {}).items():
                        document[field] = value
                    for field, value in update.get("$inc", {}).items():
                        document[field] = document.get(field, 0) + value
                    for field, value in update.get("$addToSet", {}).items():
                        values = document.setdefault(field, [])
                        if value not in values:
                            values.append(value)
                    return dict(document)

                collection.find_one.side_effect = find_one
                collection.find_one_and_update.side_effect = find_one_and_update
                collection._documents = documents
            if name == "assignment_attempt_policies":
                documents = {}

                def matches(document, query):
                    for field, expected in query.items():
                        if field == "$and":
                            if not all(matches(document, clause) for clause in expected):
                                return False
                            continue
                        if field == "$or":
                            if not any(matches(document, clause) for clause in expected):
                                return False
                            continue
                        actual = document.get(field)
                        if isinstance(expected, dict):
                            for operator, value in expected.items():
                                if operator == "$ne" and actual == value:
                                    return False
                                if operator == "$lt" and not actual < value:
                                    return False
                                if operator == "$lte" and not actual <= value:
                                    return False
                                if operator == "$gt" and not actual > value:
                                    return False
                        elif actual != expected:
                            return False
                    return True

                def find_one(query):
                    document = documents.get(query.get("_id"))
                    return dict(document) if document is not None and matches(document, query) else None

                def find_one_and_update(query, update, **kwargs):
                    policy_id = query.get("_id")
                    document = documents.get(policy_id)
                    if document is None and kwargs.get("upsert"):
                        document = dict(update.get("$setOnInsert", {}))
                        documents[policy_id] = document
                        return dict(document)
                    if document is None or not matches(document, query):
                        return None
                    document.update(update.get("$set", {}))
                    for field, value in update.get("$inc", {}).items():
                        document[field] = document.get(field, 0) + value
                    return dict(document)

                def update_one(query, update):
                    document = documents.get(query.get("_id"))
                    if document is not None and matches(document, query):
                        document.update(update.get("$set", {}))
                        return SimpleNamespace(modified_count=1)
                    return SimpleNamespace(modified_count=0)

                collection.find_one.side_effect = find_one
                collection.find_one_and_update.side_effect = find_one_and_update
                collection.update_one.side_effect = update_one
                collection._documents = documents
            self.collections[name] = collection
        return self.collections[name]

    def _request(self, method, path, *args, **kwargs):
        with patch("authentication.jwt.collection", return_value=self.auth_users), patch(
            "student_api.views.collection", side_effect=self._collection
        ), patch("core.views.collection", side_effect=self._collection), patch(
            "core.student_notifications.collection", side_effect=self._collection
        ), patch("submissions.views.collection", side_effect=self._collection
        ):
            return getattr(self.client, method)(path, *args, **kwargs)

    def test_student_cannot_write_assignment_review_fields_to_submissions_api(self):
        forbidden_fields = {
            "status": "graded",
            "grade": "100",
            "feedback": "Approved",
            "marks": 100,
            "finalMarks": 100,
            "reviewStatus": "approved",
        }
        for field, value in forbidden_fields.items():
            with self.subTest(field=field):
                response = self._request(
                    "post",
                    "/api/submissions/",
                    {"assignment_id": str(ObjectId()), field: value},
                    format="json",
                )
                self.assertEqual(response.status_code, 403)

    @patch("student_api.views.send_course_completed_email")
    @patch("student_api.views.collection")
    def test_course_completion_email_runs_after_completion_is_persisted(
        self,
        collection,
        send_email,
    ):
        from student_api.views import _persist_course_progress

        enrollment_id = ObjectId()
        student_id = ObjectId()
        course_id = ObjectId()
        enrollments = MagicMock()
        enrollments.update_one.return_value.matched_count = 1
        certificates = MagicMock()
        certificates.find_one.return_value = None
        collection.side_effect = lambda name: (
            enrollments if name == "enrollments" else certificates
        )
        enrollment = {
            "_id": enrollment_id,
            "studentId": str(student_id),
            "courseId": str(course_id),
            "status": "in-progress",
        }
        student = SimpleNamespace(
            id=str(student_id),
            name="Course Learner",
            email="learner@example.com",
        )

        fields = _persist_course_progress(
            enrollment,
            {"status": "completed", "percentage": 100},
            student=student,
            course={"_id": course_id, "title": "Python Basics"},
        )

        self.assertEqual(fields["status"], "completed")
        self.assertIn("completedAt", fields)
        enrollments.update_one.assert_called_once()
        send_email.assert_called_once()
        self.assertEqual(send_email.call_args.kwargs["course_name"], "Python Basics")
        self.assertEqual(
            send_email.call_args.kwargs["event_key"],
            f"course-completed:{student_id}:{course_id}",
        )

        _persist_course_progress(
            {**enrollment, **fields},
            {"status": "completed", "percentage": 100},
            student=student,
            course={"_id": course_id, "title": "Python Basics"},
        )
        send_email.assert_called_once()

    @patch("student_api.views.send_course_completed_email")
    @patch("student_api.views.collection")
    def test_course_completion_email_is_not_sent_when_completion_save_fails(
        self,
        collection,
        send_email,
    ):
        from student_api.views import _persist_course_progress

        enrollments = MagicMock()
        enrollments.update_one.return_value.matched_count = 0
        collection.return_value = enrollments

        with self.assertRaises(RuntimeError):
            _persist_course_progress(
                {
                    "_id": ObjectId(),
                    "studentId": str(ObjectId()),
                    "courseId": str(ObjectId()),
                    "status": "in-progress",
                },
                {"status": "completed", "percentage": 100},
                student=SimpleNamespace(
                    id=str(ObjectId()),
                    name="Learner",
                    email="learner@example.com",
                ),
                course={"title": "Course"},
            )
        send_email.assert_not_called()

    def test_attention_check_start_returns_selected_language_without_answer_key(self):
        course_id = ObjectId()
        lesson_id = ObjectId()
        lesson = {
            "_id": lesson_id,
            "attentionCheck": {
                "enabled": True,
                "questions": [{
                    "prompt": "Which process changes liquid to vapor?",
                    "options": ["Condensation", "Evaporation"],
                    "correctOptionIndices": [1],
                    "explanation": "Evaporation changes liquid into vapor.",
                    "translations": {
                        "fr": {
                            "prompt": "Quel processus transforme un liquide en vapeur ?",
                            "options": ["La condensation", "L’évaporation"],
                            "correctOptionIndices": [1],
                            "explanation": "L’évaporation transforme un liquide en vapeur.",
                        },
                    },
                }],
            },
        }
        self._collection("enrollments").find_one.return_value = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
        }
        with patch("student_api.views._course_document", return_value={"modules": [{"lessons": [lesson]}]}):
            response = self._request(
                "post",
                f"/api/courses/{course_id}/attention-checks/{lesson_id}/start",
                {"language": "fr", "sessionId": "session", "triggerIndex": 0},
                format="json",
            )

        self.assertEqual(response.status_code, 200, response.json())
        self.assertEqual(response.json()["language"], "fr")
        self.assertEqual(response.json()["question"]["prompt"], "Quel processus transforme un liquide en vapeur ?")
        self.assertEqual(response.json()["question"]["options"], ["La condensation", "L’évaporation"])
        self.assertEqual(response.json()["question"]["explanation"], "L’évaporation transforme un liquide en vapeur.")
        self.assertNotIn("correctOptionIndices", response.json()["question"])
        saved_response = self._collection("attention_check_responses").insert_one.call_args.args[0]
        self.assertEqual(saved_response["language"], "fr")

    def test_attention_check_late_answer_returns_machine_readable_expired_code(self):
        course_id = ObjectId()
        lesson_id = ObjectId()
        response_id = ObjectId()
        presented_at = datetime.now(timezone.utc) - timedelta(seconds=11)
        self._collection("attention_check_responses").find_one.return_value = {
            "_id": response_id,
            "courseId": str(course_id),
            "lessonId": str(lesson_id),
            "status": "pending",
            "presentedAt": presented_at,
            "optionCount": 2,
        }

        response = self._request(
            "post",
            f"/api/courses/{course_id}/attention-checks/{lesson_id}/submit",
            {"responseId": str(response_id), "selectedOptionIndices": [0]},
            format="json",
        )

        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()["code"], "window_ended")

    def test_attention_check_keeps_english_as_the_default_for_legacy_questions(self):
        course_id = ObjectId()
        lesson_id = ObjectId()
        lesson = {
            "_id": lesson_id,
            "attentionCheck": {
                "enabled": True,
                "questions": [{
                    "prompt": "Legacy English question",
                    "options": ["First", "Second"],
                    "correctOptionIndices": [0],
                }],
            },
        }
        self._collection("enrollments").find_one.return_value = {"_id": ObjectId()}
        with patch("student_api.views._course_document", return_value={"modules": [{"lessons": [lesson]}]}):
            response = self._request(
                "post",
                f"/api/courses/{course_id}/attention-checks/{lesson_id}/start",
                {"sessionId": "english-legacy-session", "triggerIndex": 0},
                format="json",
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["language"], "en")
        self.assertEqual(response.json()["question"]["prompt"], "Legacy English question")

    def test_attention_check_selects_unused_question_ids_across_languages_then_exhausts(self):
        course_id = ObjectId()
        lesson_id = ObjectId()
        questions = [
            {
                "_id": "shared-question-one",
                "prompt": "English question one",
                "options": ["A", "B"],
                "correctOptionIndices": [0],
                "translations": {
                    "fr": {
                        "prompt": "Question française une",
                        "options": ["A", "B"],
                        "correctOptionIndices": [0],
                    },
                },
            },
            {
                "_id": "shared-question-two",
                "prompt": "English question two",
                "options": ["C", "D"],
                "correctOptionIndices": [1],
                "translations": {
                    "fr": {
                        "prompt": "Question française deux",
                        "options": ["C", "D"],
                        "correctOptionIndices": [1],
                    },
                },
            },
        ]
        lesson = {
            "_id": lesson_id,
            "attentionCheck": {"enabled": True, "questions": questions},
        }
        self._collection("enrollments").find_one.return_value = {"_id": ObjectId()}
        response_records = self._collection("attention_check_responses")
        used_records = []
        response_records.find.return_value = used_records
        url = f"/api/courses/{course_id}/attention-checks/{lesson_id}/start"
        with (
            patch("student_api.views._course_document", return_value={"modules": [{"lessons": [lesson]}]}),
            patch("student_api.views.secrets.choice", side_effect=lambda available: available[0]),
        ):
            first = self._request(
                "post",
                url,
                {"sessionId": "shared-session", "triggerIndex": 0, "language": "en"},
                format="json",
            )
            first_record = response_records.insert_one.call_args.args[0]
            response_records.find_one.return_value = first_record
            retried_first = self._request(
                "post",
                url,
                {"sessionId": "shared-session", "triggerIndex": 0, "language": "en"},
                format="json",
            )
            response_records.find_one.return_value = None
            used_records.append({"questionId": first_record["questionId"]})
            second = self._request(
                "post",
                url,
                {"sessionId": "shared-session", "triggerIndex": 1, "language": "fr"},
                format="json",
            )
            second_record = response_records.insert_one.call_args.args[0]
            used_records.append({"questionId": second_record["questionId"]})
            exhausted = self._request(
                "post",
                url,
                {"sessionId": "shared-session", "triggerIndex": 2, "language": "fr"},
                format="json",
            )

        self.assertEqual(first.status_code, 200)
        self.assertEqual(retried_first.json()["responseId"], first.json()["responseId"])
        self.assertEqual(second.status_code, 200)
        self.assertNotEqual(first.json()["questionId"], second.json()["questionId"])
        self.assertEqual(second.json()["question"]["prompt"], "Question française deux")
        self.assertEqual(exhausted.status_code, 200)
        self.assertEqual(exhausted.json(), {"exhausted": True})
        self.assertEqual(response_records.insert_one.call_count, 2)

    def test_attention_check_does_not_fall_back_to_english_for_missing_french(self):
        course_id = ObjectId()
        lesson_id = ObjectId()
        lesson = {
            "_id": lesson_id,
            "attentionCheck": {
                "enabled": True,
                "questions": [{
                    "prompt": "English only",
                    "options": ["One", "Two"],
                    "correctOptionIndices": [0],
                }],
            },
        }
        self._collection("enrollments").find_one.return_value = {"_id": ObjectId()}
        with patch("student_api.views._course_document", return_value={"modules": [{"lessons": [lesson]}]}):
            response = self._request(
                "post",
                f"/api/courses/{course_id}/attention-checks/{lesson_id}/start",
                {"language": "fr", "sessionId": "missing-french-session", "triggerIndex": 0},
                format="json",
            )

        self.assertEqual(response.status_code, 404)
        self.assertIn("français", response.json()["message"])

    def test_course_recommendations_use_completed_course_skills_and_exclude_enrolled_courses(self):
        completed_course_id = ObjectId()
        recommended_course_id = ObjectId()
        enrolled_course_id = ObjectId()
        courses = [
            {
                "_id": completed_course_id,
                "title": "Python Foundations",
                "status": "published",
                "category": "Programming",
                "skills": ["Python", "Data Analysis"],
                "tags": ["analytics"],
            },
            {
                "_id": recommended_course_id,
                "title": "Machine Learning with Python",
                "status": "published",
                "category": "Programming",
                "skills": ["Python", "Machine Learning"],
                "tags": ["analytics"],
            },
            {
                "_id": enrolled_course_id,
                "title": "Enrolled Course",
                "status": "published",
                "skills": ["Python"],
            },
            {
                "_id": ObjectId(),
                "title": "Unrelated Design Course",
                "status": "published",
                "category": "Design",
                "skills": ["User Experience"],
                "learningObjectives": ["Design user interfaces"],
            },
        ]
        enrollments = [
            {
                "_id": ObjectId(),
                "studentId": str(self.user_id),
                "courseId": str(completed_course_id),
                "status": "completed",
            },
            {
                "_id": ObjectId(),
                "studentId": str(self.user_id),
                "courseId": str(enrolled_course_id),
                "status": "in_progress",
            },
            {
                "_id": ObjectId(),
                "studentId": str(self.user_id),
                "courseId": str(ObjectId()),
                "status": "completed",
            },
        ]
        courses_collection = self._collection("courses")
        courses_collection.find.return_value.limit.return_value = courses
        enrollment_collection = self._collection("enrollments")
        enrollment_collection.find.return_value.limit.return_value = enrollments

        response = self._request("get", "/api/courses/recommendations")

        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["completedCourseCount"], 1)
        self.assertEqual(
            [course["id"] for course in body["recommendations"]],
            [str(recommended_course_id)],
        )
        recommendation = body["recommendations"][0]
        self.assertEqual(recommendation["relatedSkills"], ["Python"])
        self.assertEqual(recommendation["newSkills"], ["Machine Learning"])
        self.assertEqual(
            recommendation["basedOnCourses"],
            [{
                "id": str(completed_course_id),
                "title": "Python Foundations",
                "complements": "Shares course-listed skills: Python.",
            }],
        )
        enrollment_query = enrollment_collection.find.call_args.args[0]
        self.assertIn({"studentId": str(self.user_id)}, enrollment_query["$or"])

    def test_recommendations_personalize_by_history_and_use_beginner_courses_without_history(self):
        marketing_course_id = ObjectId()
        seo_course_id = ObjectId()
        campaign_analytics_id = ObjectId()
        python_beginner_id = ObjectId()
        python_advanced_id = ObjectId()
        content_strategy_id = ObjectId()
        courses = [
            {
                "_id": marketing_course_id,
                "title": "Digital Marketing Foundations",
                "status": "draft",
                "category": "Marketing",
                "skills": ["SEO", "Content Strategy"],
                "learningObjectives": ["Plan digital marketing campaigns"],
                "tags": ["marketing strategy"],
            },
            {
                "_id": seo_course_id,
                "title": "SEO and Google Analytics",
                "status": "published",
                "difficulty": "Advanced",
                "category": "Marketing",
                "skills": ["SEO", "Google Analytics"],
                "learningObjectives": ["Measure digital marketing campaigns"],
                "tags": ["marketing strategy"],
            },
            {
                "_id": campaign_analytics_id,
                "title": "Campaign Analytics",
                "status": "published",
                "difficulty": "Intermediate",
                "category": "Analytics",
                "skills": ["Reporting"],
                "learningObjectives": ["Measure digital marketing campaigns"],
            },
            {
                "_id": python_beginner_id,
                "title": "Python Basics",
                "status": "published",
                "difficulty": "Beginner",
                "category": "Programming",
                "skills": ["Python"],
            },
            {
                "_id": python_advanced_id,
                "title": "Advanced Python",
                "status": "published",
                "difficulty": "Advanced",
                "category": "Programming",
                "skills": ["Python", "Data Science"],
            },
            {
                "_id": content_strategy_id,
                "title": "Content Strategy",
                "status": "published",
                "difficulty": "Intermediate",
                "category": "Marketing",
                "skills": ["Content Strategy"],
            },
        ]
        courses_collection = self._collection("courses")
        courses_collection.find.return_value.limit.return_value = courses
        enrollment_collection = self._collection("enrollments")

        enrollment_collection.find.return_value.limit.return_value = []
        beginner_response = self._request("get", "/api/courses/recommendations")
        self.assertEqual(beginner_response.status_code, 200)
        beginner_recommendations = beginner_response.json()["recommendations"]
        self.assertEqual([item["id"] for item in beginner_recommendations], [str(python_beginner_id)])
        self.assertIn("introductory", beginner_recommendations[0]["why"])

        enrollment_collection.find.return_value.limit.return_value = [
            {
                "_id": ObjectId(),
                "studentId": str(self.user_id),
                "courseId": str(marketing_course_id),
                "status": "completed",
            },
            {
                "_id": ObjectId(),
                "studentId": str(self.user_id),
                "courseId": str(content_strategy_id),
                "status": "in_progress",
            },
        ]
        marketing_response = self._request("get", "/api/courses/recommendations")
        self.assertEqual(marketing_response.status_code, 200)
        marketing_recommendations = marketing_response.json()["recommendations"]
        self.assertEqual(
            [item["id"] for item in marketing_recommendations],
            [str(seo_course_id), str(campaign_analytics_id)],
        )
        self.assertIn("SEO", marketing_recommendations[0]["why"])
        self.assertIn("learning outcomes", marketing_recommendations[1]["why"])

        python_user_id = ObjectId()
        python_token = jwt.encode(
            {"sub": str(python_user_id), "role": "student", "type": "access"},
            settings.SECRET_KEY,
            algorithm="HS256",
        )
        self.client = APIClient()
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {python_token}")
        self.auth_users.find_one.return_value = {
            **self.user_document,
            "_id": python_user_id,
            "email": "python-learner@example.com",
        }
        enrollment_collection.find.return_value.limit.return_value = [{
            "_id": ObjectId(),
            "studentId": str(python_user_id),
            "courseId": str(python_beginner_id),
            "status": "completed",
        }]
        python_response = self._request("get", "/api/courses/recommendations")
        self.assertEqual(python_response.status_code, 200)
        python_recommendations = python_response.json()["recommendations"]
        self.assertEqual([item["id"] for item in python_recommendations], [str(python_advanced_id)])
        self.assertIn("Python", python_recommendations[0]["why"])
        python_enrollment_query = enrollment_collection.find.call_args.args[0]
        self.assertIn({"studentId": str(python_user_id)}, python_enrollment_query["$or"])

    def test_dashboard_endpoints_return_expected_empty_json_shapes(self):
        cases = [
            ("/api/enrollments/me", "enrollments"),
            ("/api/courses/recommendations", "recommendations"),
            ("/api/learning/summary", "summary"),
            ("/api/certificates", "certificates"),
            ("/api/notifications/me", "notifications"),
            ("/api/referrals/me", "codes"),
            ("/api/courses", "courses"),
            ("/api/courses/", "courses"),
        ]
        for path, key in cases:
            with self.subTest(path=path):
                response = self._request("get", path)
                self.assertEqual(response.status_code, 200)
                self.assertTrue(response["Content-Type"].startswith("application/json"))
                self.assertIn(key, response.json())
                if key == "summary":
                    self.assertEqual(response.json()[key]["enrolledCourses"], 0)
                    self.assertEqual(response.json()[key]["totalLessons"], 0)
                else:
                    self.assertEqual(response.json()[key], [])

        activity = self._request(
            "get",
            "/api/learning/activity?start=2025-01-01&end=2025-01-07",
        )
        self.assertEqual(activity.status_code, 200)
        self.assertEqual(len(activity.json()["days"]), 7)
        self.assertTrue(all(day["seconds"] == 0 for day in activity.json()["days"]))

    def test_unauthenticated_student_api_returns_json_401(self):
        self.client.credentials()
        response = self.client.get("/api/learning/summary")

        self.assertEqual(response.status_code, 401)
        self.assertTrue(response["Content-Type"].startswith("application/json"))

    def test_pending_hustler_cannot_access_learning_and_activity_apis(self):
        self.user_document.update({
            "status": "pending",
            "approvalStatus": "pending",
        })
        course_id = ObjectId()
        cases = [
            ("get", "/api/enrollments/me", None),
            ("get", "/api/learning/summary", None),
            ("get", f"/api/courses/{course_id}/learning-content", None),
            ("get", f"/api/courses/{course_id}/", None),
            ("get", "/api/assignments/", None),
            ("get", "/api/submissions/", None),
            ("post", f"/api/courses/{course_id}/assignments/{ObjectId()}/submissions", {}, "json"),
        ]
        for case in cases:
            method, path, body, *format_value = case
            with self.subTest(path=path):
                response = self._request(
                    method,
                    path,
                    *([body] if body is not None else []),
                    **({"format": format_value[0]} if format_value else {}),
                )
                self.assertEqual(response.status_code, 403)
                self.assertIn("pending administrator approval", response.json().get("message", response.json().get("detail", "")).lower())


    def test_existing_pending_session_unlocks_learning_apis_after_approval(self):
        self.user_document.update({
            "status": "pending",
            "approvalStatus": "pending",
        })

        pending_response = self._request("get", "/api/learning/summary")
        self.assertEqual(pending_response.status_code, 403)

        self.user_document.update({
            "status": "approved",
            "approvalStatus": "approved",
        })
        approved_response = self._request("get", "/api/learning/summary")

        self.assertEqual(approved_response.status_code, 200)
        self.assertEqual(approved_response.json()["summary"]["enrolledCourses"], 0)

    def test_pending_hustler_preview_api_returns_only_selected_course_videos(self):
        self.user_document.update({
            "status": "pending",
            "approvalStatus": "pending",
        })
        course_id = ObjectId()
        selected_id = ObjectId()
        locked_id = ObjectId()
        later_module_id = ObjectId()
        course = {
            "_id": course_id,
            "title": "Python Fundamentals",
            "description": "A course description",
            "status": "published",
            "modules": [{
                "title": "Module One",
                "contentItems": [
                    {
                        "_id": selected_id,
                        "type": "video-lesson",
                        "title": "Welcome",
                        "videoUrl": "https://res.cloudinary.com/test/video/upload/welcome.mp4",
                        "previewEnabled": True,
                    },
                    {
                        "_id": locked_id,
                        "type": "video-lesson",
                        "title": "Locked lesson",
                        "videoUrl": "https://res.cloudinary.com/test/video/upload/locked.mp4",
                        "previewEnabled": True,
                    },
                    {
                        "_id": ObjectId(),
                        "type": "video-lesson",
                        "title": "Later module video",
                        "videoUrl": "https://res.cloudinary.com/test/video/upload/later-module.mp4",
                        "previewEnabled": True,
                    },
                    {
                        "_id": ObjectId(),
                        "type": "quiz",
                        "title": "Locked quiz",
                        "questions": [{"prompt": "Hidden question"}],
                    },
                    {
                        "_id": ObjectId(),
                        "type": "note",
                        "title": "Locked notes",
                        "content": "Hidden course notes",
                    },
                ],
            }, {
                "title": "Module Two",
                "contentItems": [{
                    "_id": later_module_id,
                    "type": "video-lesson",
                    "title": "Later module intro",
                    "videoUrl": "https://res.cloudinary.com/test/video/upload/module-two.mp4",
                    "previewEnabled": True,
                }],
            }],
            "assignments": [{"title": "Locked assignment"}],
        }
        courses = self._collection("courses")
        cursor = MagicMock()
        cursor.limit.return_value = [course]
        cursor.__iter__.return_value = iter([course])
        courses.find.return_value = cursor

        response = self._request("get", "/api/courses/previews")

        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(len(body["courses"]), 1)
        preview_course = body["courses"][0]
        self.assertEqual(preview_course["id"], str(course_id))
        self.assertEqual(len(preview_course["previewVideos"]), 1)
        self.assertEqual(preview_course["previewVideos"][0]["id"], str(selected_id))
        self.assertEqual(preview_course["previewVideos"][0]["label"], "Preview")
        self.assertNotIn("modules", preview_course)
        self.assertNotIn("assignments", preview_course)

    def test_pending_preview_requires_first_video_in_first_module_to_be_selected(self):
        self.user_document.update({
            "status": "pending",
            "approvalStatus": "pending",
        })
        course = {
            "_id": ObjectId(),
            "title": "Python Fundamentals",
            "status": "published",
            "modules": [{
                "contentItems": [{
                    "_id": ObjectId(),
                    "type": "video-lesson",
                    "title": "First video",
                    "videoUrl": "https://res.cloudinary.com/test/video/upload/first.mp4",
                    "previewEnabled": False,
                }, {
                    "_id": ObjectId(),
                    "type": "video-lesson",
                    "title": "Second video",
                    "videoUrl": "https://res.cloudinary.com/test/video/upload/second.mp4",
                    "previewEnabled": True,
                }],
            }],
        }
        cursor = MagicMock()
        cursor.limit.return_value = [course]
        cursor.__iter__.return_value = iter([course])
        self._collection("courses").find.return_value = cursor

        response = self._request("get", "/api/courses/previews")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["courses"], [])

    def test_pending_course_list_exposes_preview_content_but_not_full_course_materials(self):
        self.user_document.update({
            "status": "pending",
            "approvalStatus": "pending",
        })
        course = {
            "_id": ObjectId(),
            "title": "Python Fundamentals",
            "status": "published",
            "modules": [{
                "contentItems": [{
                    "_id": ObjectId(),
                    "type": "video-lesson",
                    "title": "Preview lesson",
                    "videoUrl": "https://res.cloudinary.com/test/video/upload/preview.mp4",
                    "previewEnabled": True,
                }, {
                    "_id": ObjectId(),
                    "type": "video-lesson",
                    "title": "Locked lesson",
                    "videoUrl": "https://res.cloudinary.com/test/video/upload/locked.mp4",
                    "previewEnabled": False,
                }],
            }],
        }
        cursor = MagicMock()
        cursor.__iter__.return_value = iter([course])
        self._collection("courses").find.return_value = cursor

        response = self._request("get", "/api/courses/")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json()["courses"]), 1)
        listed_course = response.json()["courses"][0]
        self.assertEqual(len(listed_course["previewVideos"]), 1)
        self.assertNotIn("modules", listed_course)

    def test_main_admin_can_load_own_notifications_without_being_logged_out(self):
        self.user_document["role"] = "main_admin"
        token = jwt.encode(
            {"sub": str(self.user_id), "role": "main_admin", "type": "access"},
            settings.SECRET_KEY,
            algorithm="HS256",
        )
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")

        response = self._request("get", "/api/notifications/me")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"notifications": [], "unreadCount": 0})

    def test_main_admin_notification_history_includes_old_records_and_marks_read(self):
        self.user_document["role"] = "main_admin"
        token = jwt.encode(
            {"sub": str(self.user_id), "role": "main_admin", "type": "access"},
            settings.SECRET_KEY,
            algorithm="HS256",
        )
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")
        notification_id = ObjectId()
        records = [
            {
                "_id": ObjectId(),
                "recipientRole": "main_admin",
                "recipientId": self.user_id,
                "type": "independent_student_registered",
                "title": "Earlier registration",
                "message": "A student registered earlier.",
                "isRead": True,
                "readAt": datetime(2026, 12, 1, tzinfo=timezone.utc),
                "createdAt": datetime(2026, 12, 1, tzinfo=timezone.utc),
                "deletedAt": None,
            },
            {
                "_id": notification_id,
                "recipientId": str(self.user_id),
                "type": "independent_student_registered",
                "title": "New registration",
                "message": "A student registered.",
                "isRead": False,
                "readAt": None,
                "createdAt": datetime(2026, 12, 2, tzinfo=timezone.utc),
                "deletedAt": None,
            },
        ]
        notifications = self._collection("notifications")
        cursors = []

        def find_notifications(_query):
            cursor = MagicMock()
            cursor.sort.return_value = cursor
            cursor.__iter__.return_value = iter(records)
            cursors.append(cursor)
            return cursor

        notifications.find.side_effect = find_notifications

        response = self._request("get", "/api/notifications/me")

        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(
            [notification["title"] for notification in body["notifications"]],
            ["Earlier registration", "New registration"],
        )
        self.assertEqual(body["unreadCount"], 1)
        self.assertTrue(body["notifications"][0]["isRead"])
        self.assertFalse(body["notifications"][1]["isRead"])
        notifications.find.assert_called_once()
        cursors[0].limit.assert_not_called()

        def mark_notification(_query, update, **_kwargs):
            records[1].update(update["$set"])
            return records[1]

        notifications.find_one_and_update.side_effect = mark_notification
        marked = self._request(
            "patch",
            f"/api/notifications/{notification_id}/read",
            {},
            format="json",
        )
        self.assertEqual(marked.status_code, 200)
        update_query, update = notifications.find_one_and_update.call_args.args[:2]
        self.assertEqual(update["$set"]["isRead"], True)
        self.assertEqual(update["$set"]["readAt"].tzinfo, timezone.utc)

        def contains_recipient(query):
            if isinstance(query, dict):
                if query.get("recipientId") in {self.user_id, str(self.user_id)}:
                    return True
                return any(contains_recipient(value) for value in query.values())
            if isinstance(query, list):
                return any(contains_recipient(value) for value in query)
            return False

        self.assertTrue(contains_recipient(update_query))

        refreshed = self._request("get", "/api/notifications/me")
        self.assertEqual(refreshed.status_code, 200)
        self.assertEqual(refreshed.json()["unreadCount"], 0)
        self.assertTrue(refreshed.json()["notifications"][1]["isRead"])
        cursors[1].limit.assert_not_called()

    def test_student_notifications_include_legacy_records_and_count_unread(self):
        notifications = self._collection("notifications")
        notification_id = ObjectId()
        cursor = MagicMock()
        cursor.sort.return_value = cursor
        cursor.limit.return_value = [{
            "_id": notification_id,
            "recipientRole": "student",
            "recipientId": self.user_id,
            "eventKey": "course-assigned",
            "type": "course_assigned",
            "title": "New course added",
            "message": "You are enrolled in Python.",
            "link": "/student/course/course-id/learn",
            "metadata": {"courseId": "course-id"},
            "readAt": None,
            "createdAt": datetime.now(timezone.utc),
        }]
        notifications.find.return_value = cursor
        notifications.count_documents.return_value = 3

        response = self._request("get", "/api/notifications/me")

        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertEqual(body["unreadCount"], 3)
        self.assertEqual(body["notifications"][0]["id"], str(notification_id))
        self.assertFalse(body["notifications"][0]["isRead"])
        query = notifications.find.call_args.args[0]
        recipient_filter = next(
            clause for clause in query["$and"]
            if "$or" in clause and any("recipientId" in item for item in clause["$or"])
        )
        self.assertIn({"recipientId": self.user_id}, recipient_filter["$or"])
        role_filter = next(
            clause for clause in query["$and"]
            if "$or" in clause and {"recipientRole": "student"} in clause["$or"]
        )
        self.assertIsNotNone(role_filter)
        self.assertIn({"deletedAt": None}, query["$and"])

    def test_student_notification_actions_mark_read_all_and_soft_delete(self):
        notifications = self._collection("notifications")
        notification_id = ObjectId()

        read_all = self._request("patch", "/api/notifications/read-all", {}, format="json")
        self.assertEqual(read_all.status_code, 200)
        read_all_query, read_all_update = notifications.update_many.call_args.args
        self.assertEqual(read_all_update["$set"]["isRead"], True)
        self.assertEqual(read_all_update["$set"]["readAt"].tzinfo, timezone.utc)

        def contains_student_recipient(value):
            if isinstance(value, dict):
                if value.get("recipientId") == self.user_id:
                    return True
                return any(contains_student_recipient(item) for item in value.values())
            if isinstance(value, list):
                return any(contains_student_recipient(item) for item in value)
            return False

        self.assertTrue(contains_student_recipient(read_all_query))

        notifications.find_one_and_update.return_value = {
            "_id": notification_id,
            "isRead": True,
            "readAt": datetime.now(timezone.utc),
        }
        marked = self._request(
            "patch",
            f"/api/notifications/{notification_id}/read",
            {},
            format="json",
        )
        self.assertEqual(marked.status_code, 200)
        self.assertTrue(notifications.find_one_and_update.call_args.args[1]["$set"]["isRead"])

        deleted = self._request("delete", f"/api/notifications/{notification_id}")
        self.assertEqual(deleted.status_code, 200)
        self.assertIn("deletedAt", notifications.find_one_and_update.call_args.args[1]["$set"])
        notifications.delete_one.assert_not_called()

    def test_student_notification_creation_is_idempotent_for_an_event(self):
        from core.student_notifications import create_student_notification

        notifications = MagicMock()
        saved = {}

        def find_one(query):
            if "eventKey" in query:
                return next(
                    (
                        item for item in saved.values()
                        if item.get("eventKey") == query["eventKey"]
                        and item.get("recipientRole") == query["recipientRole"]
                    ),
                    None,
                )
            return saved.get(query.get("_id"))

        def update_one(query, update, upsert):
            saved.setdefault(query["_id"], update["$setOnInsert"])

        notifications.find_one.side_effect = find_one
        notifications.update_one.side_effect = update_one
        with patch("core.student_notifications.collection", return_value=notifications):
            first = create_student_notification(
                recipient_id=self.user_id,
                event_key=f"assignment-submitted:{self.user_id}:submission",
                notification_type="assignment_submitted",
                title="Assignment submitted",
                message="Your assignment was submitted.",
            )
            second = create_student_notification(
                recipient_id=self.user_id,
                event_key=f"assignment-submitted:{self.user_id}:submission",
                notification_type="assignment_submitted",
                title="Assignment submitted",
                message="Your assignment was submitted.",
            )

        self.assertEqual(first["_id"], second["_id"])
        self.assertEqual(len(saved), 1)
        notifications.update_one.assert_called_once()

    def test_daily_reminders_include_real_assignment_deadlines(self):
        from student_api import views

        now = datetime.now(timezone.utc)
        course_id = ObjectId()
        enrollment = {
            "_id": ObjectId(),
            "courseId": str(course_id),
            "completedLessonIds": [],
        }
        course = {"_id": course_id, "title": "Python Fundamentals"}
        assignment = {"_id": ObjectId(), "title": "Build a calculator"}
        lesson = {"_id": ObjectId()}
        quiz = {"_id": ObjectId()}
        enrollment_collection = MagicMock()
        cursor = MagicMock()
        cursor.sort.return_value = cursor
        cursor.limit.return_value = [enrollment]
        enrollment_collection.find.return_value = cursor

        with patch("student_api.views.collection", return_value=enrollment_collection), patch(
            "student_api.views._course_document", return_value=course
        ), patch("student_api.views._course_lessons", return_value=[lesson]), patch(
            "student_api.views._course_quizzes", return_value=[quiz]
        ), patch("student_api.views._course_assignments", return_value=[assignment]), patch(
            "student_api.views._student_quiz_attempts", return_value=[]
        ), patch("student_api.views._student_submissions", return_value=[]), patch(
            "student_api.views._assignment_due_date",
            return_value=now + timedelta(hours=1),
        ), patch("student_api.views.create_student_notification") as create_notification:
            views._create_daily_student_reminders(SimpleNamespace(
                id=self.user_id,
                role="student",
                account_type="hustler",
                student_type=None,
            ))

        types = {
            call.kwargs["notification_type"]
            for call in create_notification.call_args_list
        }
        self.assertEqual(types, {"assignment_due", "course_incomplete"})
        self.assertTrue(all(call.kwargs["recipient_id"] == self.user_id for call in create_notification.call_args_list))

    def test_unmatched_api_route_returns_json_404(self):
        self.client.credentials()
        response = self.client.get("/api/not-a-student-endpoint")

        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json(), {"message": "API route not found."})

    def test_student_course_payload_hides_quiz_answer_keys(self):
        course = {
            "_id": ObjectId(),
            "title": "Course with a quiz",
            "status": "published",
            "modules": [{
                "quizzes": [{
                    "questions": [{
                        "_id": ObjectId(),
                        "prompt": "Question",
                        "options": ["A", "B"],
                        "correctOptionIndices": [1],
                        "correctOptionIndex": 1,
                        "correctAnswer": "B",
                    }],
                }],
            }],
        }
        cursor = self._collection("courses").find.return_value
        cursor.__iter__.return_value = [course]

        response = self._request("get", "/api/courses/")

        question = response.json()["courses"][0]["modules"][0]["quizzes"][0]["questions"][0]
        self.assertEqual(question["options"], ["A", "B"])
        self.assertNotIn("correctOptionIndices", question)
        self.assertNotIn("correctOptionIndex", question)
        self.assertNotIn("correctAnswer", question)

    def test_student_course_results_returns_only_grades_page_course_fields(self):
        course_id = ObjectId()
        lesson_id = ObjectId()
        quiz_id = ObjectId()
        assignment_id = ObjectId()
        self.user_document["accountType"] = "independent"
        enrollment = {
            "_id": ObjectId(),
            "courseId": str(course_id),
            "completedLessonIds": [str(lesson_id)],
            "startedLessonIds": [],
        }
        course = {
            "_id": course_id,
            "title": "Results course",
            "thumbnailUrl": "https://example.test/course.png",
            "resources": [{"large": "unneeded"}],
            "modules": [{
                "lessons": [{"_id": lesson_id, "title": "Lesson", "videoUrl": "unneeded"}],
                "contentItems": [{
                    "type": "quiz",
                    "quiz": {
                        "_id": quiz_id,
                        "title": "Quiz",
                        "questions": [{"prompt": "Not needed for results"}],
                    },
                }],
            }],
            "quizzes": [{
                "_id": quiz_id,
                "title": "Quiz",
                "questions": [{"prompt": "Not needed for results"}],
            }],
            "assignments": [{
                "_id": assignment_id,
                "title": "Assignment",
                "points": 20,
                "instructions": "Not needed for results",
            }],
        }
        reviewed_at = datetime.now(timezone.utc)
        submission = {
            "_id": ObjectId(),
            "assignmentId": str(assignment_id),
            "status": "approved",
            "reviewStatus": "approved",
            "gradingStatus": "Admin Reviewed",
            "finalMarks": 18,
            "maximumMarks": 100,
            "academicStatus": "Failed",
            "result": "FAIL",
            "passed": False,
            "reviewComment": "Good work.",
            "reviewedAt": reviewed_at,
            "aiEvaluation": {"maximumMarks": 20, "feedback": "Not needed for results"},
        }
        quiz_attempt = {
            "_id": ObjectId(),
            "quizId": str(quiz_id),
            "status": "submitted",
            "passed": True,
            "scorePercentage": 90,
            "questions": [{"prompt": "Not needed for results"}],
        }
        self._collection("enrollments").find_one.return_value = enrollment
        self._collection("courses").find_one.return_value = course
        self._collection("submissions").find.return_value.limit.return_value = [submission]
        self._collection("assignment_submissions").find.return_value.limit.return_value = [submission]
        self._collection("quiz_attempts").find.return_value.sort.return_value.limit.return_value = [quiz_attempt]

        response = self._request("get", f"/api/courses/{course_id}/results")

        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["course"]["title"], "Results course")
        self.assertEqual(payload["course"]["quizzes"], [{"_id": str(quiz_id), "title": "Quiz"}])
        result_assignment = payload["course"]["assignments"][0]
        self.assertEqual(result_assignment["_id"], str(assignment_id))
        self.assertEqual(result_assignment["title"], "Assignment")
        self.assertEqual(result_assignment["points"], 20)
        self.assertEqual(payload["course"]["modules"][0]["lessons"][0]["_id"], str(lesson_id))
        self.assertNotIn("resources", payload["course"])
        self.assertNotIn("questions", payload["course"]["quizzes"][0])
        self.assertEqual(payload["enrollment"]["completedLessonIds"], [str(lesson_id)])
        self.assertEqual(payload["assignmentSubmissions"][0]["finalMarks"], 18)
        self.assertEqual(payload["assignmentSubmissions"][0]["reviewComment"], "Good work.")
        self.assertEqual(payload["assignmentSubmissions"][0]["reviewStatus"], "approved")
        self.assertEqual(payload["assignmentSubmissions"][0]["result"], "FAIL")
        self.assertEqual(
            datetime.fromisoformat(payload["assignmentSubmissions"][0]["reviewedAt"].replace("Z", "+00:00")),
            reviewed_at,
        )
        self.assertEqual(payload["quizAttempts"][0]["scorePercentage"], 90)
        submission_projections = [
            call.args[1]
            for call in self._collection("submissions").find.call_args_list
            if len(call.args) > 1
        ]
        self.assertTrue(submission_projections)
        submission_projection = submission_projections[0]
        self.assertIn("aiEvaluation.maximumMarks", submission_projection)
        self.assertNotIn("aiEvaluation.feedback", submission_projection)
        self.assertIn("reviewComment", submission_projection)
        self.assertIn("reviewedAt", submission_projection)
        attempt_projection = self._collection("quiz_attempts").find.call_args.args[1]
        self.assertNotIn("questions", attempt_projection)
        course_queries = self._collection("courses").find_one.call_args_list
        self.assertTrue(all(
            "resources" not in call.args[1]
            for call in course_queries
        ))

    def test_student_dashboard_omits_unsaved_quizzes_but_keeps_saved_quizzes(self):
        saved_quiz_id = ObjectId()
        course = {
            "_id": ObjectId(),
            "title": "Course with saved and unsaved quizzes",
            "status": "published",
            "quizzes": [
                {"title": "Unsaved course quiz"},
                {"_id": saved_quiz_id, "title": "Saved course quiz"},
            ],
            "modules": [{
                "quiz": {"title": "Unsaved legacy module quiz"},
                "contentItems": [
                    {
                        "type": "quiz",
                        "title": "Unsaved item quiz",
                        "quiz": {"title": "Unsaved item quiz"},
                    },
                    {
                        "type": "quiz",
                        "title": "Saved item quiz",
                        "quiz": {"_id": saved_quiz_id, "title": "Saved item quiz"},
                    },
                ],
            }],
        }
        self._collection("courses").find.return_value.__iter__.return_value = [course]

        response = self._request("get", "/api/courses/")

        self.assertEqual(response.status_code, 200)
        student_course = response.json()["courses"][0]
        self.assertEqual(
            [quiz["title"] for quiz in student_course["quizzes"]],
            ["Saved course quiz"],
        )
        module = student_course["modules"][0]
        self.assertNotIn("quiz", module)
        self.assertEqual(
            [item["title"] for item in module["contentItems"]],
            ["Saved item quiz"],
        )
        self.assertEqual(
            module["contentItems"][0]["quiz"]["_id"],
            str(saved_quiz_id),
        )

    def test_hustler_course_list_uses_published_status_and_does_not_enroll(self):
        published_id = ObjectId()
        published_course = {
            "_id": published_id,
            "title": "Published course with stale flags",
            "status": "published",
            "published": False,
            "isPublished": False,
            "is_published": False,
        }
        draft_course = {
            "_id": ObjectId(),
            "title": "Draft course",
            "status": "draft",
            "published": True,
            "isPublished": True,
            "is_published": True,
        }
        unpublished_course = {
            "_id": ObjectId(),
            "title": "Unpublished course",
            "status": "unpublished",
        }
        self._collection("courses").find.return_value.__iter__.return_value = [
            published_course,
            draft_course,
            unpublished_course,
        ]

        response = self._request("get", "/api/courses")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            [course["_id"] for course in response.json()["courses"]],
            [str(published_id)],
        )
        self._collection("enrollments").find.assert_not_called()
        self._collection("enrollments").insert_one.assert_not_called()

    def test_college_course_list_keeps_existing_publication_flag_filter(self):
        self.user_document.update({
            "accountType": "college",
            "studentType": "college",
        })
        course = {
            "_id": ObjectId(),
            "title": "Published course with stale flags",
            "status": "published",
            "published": False,
        }
        self._collection("courses").find.return_value.limit.return_value = [course]

        response = self._request("get", "/api/courses")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["courses"], [])

    def test_hustler_course_list_returns_published_courses_past_old_limit(self):
        courses = [
            {"_id": ObjectId(), "title": f"Published course {index}", "status": "published"}
            for index in range(101)
        ]
        course_cursor = self._collection("courses").find.return_value
        course_cursor.__iter__.return_value = courses

        response = self._request("get", "/api/courses")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json()["courses"]), 101)
        course_cursor.limit.assert_not_called()

    def test_student_course_payload_exposes_saved_manual_transcript_cues(self):
        cues = [
            {"startTimeMs": 0, "endTimeMs": 2000, "text": "Opening line."},
            {"startTimeMs": 2000, "endTimeMs": 4000, "text": "Second line."},
        ]
        course = {
            "_id": ObjectId(),
            "title": "Course with manual transcript",
            "status": "published",
            "modules": [{
                "contentItems": [
                    {
                        "_id": "lesson-1",
                        "type": "video-lesson",
                        "videoAudioLanguage": "en",
                        "audioTracks": [{"language": "fr"}],
                        "transcriptSource": "manual",
                        "transcriptFormat": "srt",
                        "transcriptCues": cues,
                        "languageVersions": {
                            "en": {
                                "videoUrl": "https://res.cloudinary.com/test/video/upload/english.mp4",
                                "transcriptText": "Opening line. Second line.",
                                "subtitleCues": cues,
                            },
                            "fr": {
                                "videoUrl": "https://res.cloudinary.com/test/video/upload/french.mp4",
                                "transcriptText": "Première ligne. Deuxième ligne.",
                                "subtitleCues": cues,
                            },
                        },
                    },
                    {
                        "_id": "lesson-2",
                        "type": "video-lesson",
                        "transcriptSource": "manual",
                        "transcriptFormat": "text",
                        "transcriptText": "Plain transcript, first line.\nSecond line.",
                        "transcriptCues": [],
                    },
                ],
            }],
        }
        cursor = self._collection("courses").find.return_value
        cursor.__iter__.return_value = [course]

        response = self._request("get", "/api/courses/")

        self.assertEqual(response.status_code, 200)
        student_lessons = response.json()["courses"][0]["modules"][0]["contentItems"]
        self.assertEqual(student_lessons[0]["transcriptSource"], "manual")
        self.assertEqual(student_lessons[0]["transcriptCues"], cues)
        self.assertEqual(
            student_lessons[0]["languageVersions"]["en"]["videoUrl"],
            "https://res.cloudinary.com/test/video/upload/english.mp4",
        )
        self.assertEqual(
            student_lessons[0]["languageVersions"]["fr"]["videoUrl"],
            "https://res.cloudinary.com/test/video/upload/french.mp4",
        )
        self.assertNotIn("videoAudioLanguage", student_lessons[0])
        self.assertNotIn("audioTracks", student_lessons[0])
        self.assertEqual(student_lessons[1]["transcriptText"], "Plain transcript, first line.\nSecond line.")
        self.assertEqual(student_lessons[1]["transcriptCues"], [])
        self.assertEqual(
            student_lessons[0]["languageVersions"]["fr"]["transcriptText"],
            "Première ligne. Deuxième ligne.",
        )
        self.assertEqual(student_lessons[0]["languageVersions"]["fr"]["subtitleCues"], cues)

    def test_certificate_page_includes_in_progress_enrollment_requirements(self):
        course_id = ObjectId()
        lesson_id = ObjectId()
        course = {
            "_id": course_id,
            "title": "Learning course",
            "modules": [{"lessons": [{"_id": lesson_id, "title": "First lesson"}]}],
        }
        enrollment = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
            "courseProgress": 0,
            "completedLessonIds": [],
        }
        self._collection("courses").find_one.return_value = course
        enrollment_cursor = self._collection("enrollments").find.return_value
        enrollment_cursor.limit.return_value = [enrollment]

        response = self._request("get", "/api/certificates")

        self.assertEqual(response.status_code, 200)
        course_status = response.json()["certificates"][0]
        self.assertEqual(course_status["courseName"], "Learning course")
        self.assertIsNone(course_status["certificate"])
        self.assertEqual(course_status["pendingRequirements"][0]["id"], str(lesson_id))

    def test_certificate_page_loads_attempts_for_all_course_quizzes_in_one_query(self):
        course_id = ObjectId()
        passed_quiz_id = ObjectId()
        pending_quiz_id = ObjectId()
        course = {
            "_id": course_id,
            "title": "Quiz course",
            "quizzes": [
                {"_id": passed_quiz_id, "title": "Passed quiz"},
                {"_id": pending_quiz_id, "title": "Pending quiz"},
            ],
        }
        enrollment = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
            "completedLessonIds": [],
        }
        self._collection("courses").find_one.return_value = course
        self._collection("enrollments").find.return_value.limit.return_value = [enrollment]
        attempts = self._collection("quiz_attempts")
        attempts.find.return_value = [{
            "quizId": str(passed_quiz_id),
            "status": "submitted",
            "passed": True,
        }]

        response = self._request("get", "/api/certificates")

        self.assertEqual(response.status_code, 200)
        certificate_status = response.json()["certificates"][0]
        self.assertEqual(certificate_status["progress"]["percentage"], 50)
        self.assertEqual(
            [item["id"] for item in certificate_status["pendingRequirements"]],
            [str(pending_quiz_id)],
        )
        attempts.find.assert_called_once()

    def test_failed_assignment_does_not_complete_course_or_issue_certificate(self):
        course_id, assignment_id = ObjectId(), ObjectId()
        course = {
            "_id": course_id,
            "title": "Assignment course",
            "generateCertificate": True,
            "assignments": [{"_id": assignment_id, "title": "Final assignment"}],
        }
        enrollment = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
            "status": "completed",
            "courseProgress": 100,
        }
        rejected_submission = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
            "assignmentId": str(assignment_id),
            "status": "approved",
            "reviewStatus": "rejected",
            "academicStatus": "Failed",
            "passed": False,
        }
        self._collection("courses").find_one.return_value = course
        self._collection("enrollments").find.return_value.limit.return_value = [enrollment]
        self._collection("submissions").find.return_value.limit.return_value = [rejected_submission]

        response = self._request("get", "/api/certificates")

        self.assertEqual(response.status_code, 200)
        certificate_status = response.json()["certificates"][0]
        self.assertIsNone(certificate_status["certificate"])
        self.assertEqual(certificate_status["progress"]["percentage"], 0)
        self.assertEqual(
            certificate_status["pendingRequirements"][0]["status"],
            "resubmit",
        )

    def test_completed_course_automatically_issues_certificate_with_template_snapshot(self):
        course_id = ObjectId()
        lesson_id = ObjectId()
        course = {
            "_id": course_id,
            "title": "Certificate course",
            "generateCertificate": True,
            "modules": [{"lessons": [{"_id": lesson_id, "title": "Final lesson"}]}],
        }
        enrollment = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
            "status": "completed",
            "courseProgress": 100,
            "completedLessonIds": [str(lesson_id)],
            "updatedAt": datetime(2026, 11, 27, tzinfo=timezone.utc),
        }
        template = {
            "_id": "active",
            "secureUrl": "https://res.cloudinary.com/test/image/upload/background-v1.png",
            "publicId": "aihustle-lms/certificate_template/admin/v1",
            "resourceType": "image",
            "format": "png",
            "originalName": "background-v1.png",
            "bytes": 128,
            "version": 1,
        }
        self._collection("courses").find_one.return_value = course
        self._collection("enrollments").find.return_value.limit.return_value = [enrollment]
        self._collection("certificate_templates").find_one.return_value = template

        with patch("student_api.views.create_student_notification") as create_notification:
            response = self._request("get", "/api/certificates")

        self.assertEqual(response.status_code, 200)
        certificate = response.json()["certificates"][0]["certificate"]
        self.assertEqual(certificate["studentName"], "External Learner")
        self.assertEqual(certificate["courseName"], "Certificate course")
        self.assertTrue(certificate["certificateId"].startswith("AH-"))
        self.assertNotIn("templateSnapshot", certificate)
        saved = self._collection("certificates").insert_one.call_args.args[0]
        self.assertEqual(saved["templateSnapshot"]["secureUrl"], template["secureUrl"])
        self.assertEqual(saved["templateSnapshot"]["version"], 1)
        self.assertEqual(saved["renderVersion"], 1)
        self.assertEqual(saved["completedAt"], enrollment["updatedAt"])
        self.assertEqual(
            create_notification.call_args.kwargs["notification_type"],
            "certificate_available",
        )
        self.assertEqual(create_notification.call_args.kwargs["recipient_id"], str(self.user_id))

        replacement = {
            **template,
            "secureUrl": "https://res.cloudinary.com/test/image/upload/background-v2.png",
            "version": 2,
        }
        self._collection("certificate_templates").find_one.return_value = replacement
        self._collection("certificates").find.return_value.limit.return_value = [saved]
        second_response = self._request("get", "/api/certificates")

        self.assertEqual(second_response.status_code, 200)
        self.assertEqual(self._collection("certificates").insert_one.call_count, 1)
        self.assertEqual(saved["templateSnapshot"]["secureUrl"], template["secureUrl"])

    def test_generated_certificate_pdf_uses_its_saved_template_snapshot(self):
        certificate = {
            "_id": "course-completion-test",
            "certificateId": "AH-CERT123",
            "studentName": "External Learner",
            "courseName": "Certificate course",
            "completedAt": datetime(2026, 11, 28, tzinfo=timezone.utc),
            "renderVersion": 1,
            "templateSnapshot": {
                "secureUrl": "https://res.cloudinary.com/test/image/upload/background-v1.png",
            },
        }
        self._collection("certificates").find_one.return_value = certificate
        background = Image.new("RGB", (4, 3), "white")
        with patch("student_api.certificate_generation._download_template", return_value=background):
            response = self._request("get", "/api/certificates/AH-CERT123/pdf")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Content-Type"], "application/pdf")
        self.assertIn(b"%PDF-", response.content[:10])
        self.assertIn("inline", response["Content-Disposition"])

    def test_quiz_start_assigns_saved_question_ids_and_configured_timer(self):
        course_id, quiz_id = ObjectId(), ObjectId()
        enrollment = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
        }
        questions = [
            {
                "prompt": f"Question {index + 1}",
                "options": ["A", "B", "C", "D"],
                "correctOptionIndices": [index % 4],
            }
            for index in range(5)
        ]
        course = {
            "_id": course_id,
            "quizzes": [{
                "_id": quiz_id,
                "passingPercentage": 70,
                "timeLimitMinutes": 12,
                "questions": questions,
            }],
        }
        self._collection("enrollments").find_one.return_value = enrollment
        self._collection("courses").find_one.return_value = course
        attempts = self._collection("quiz_attempts")
        attempts.insert_one.return_value.inserted_id = ObjectId()
        attempts.find.return_value.sort.return_value.limit.side_effect = lambda _limit: (
            [dict(attempts.insert_one.call_args.args[0])]
            if attempts.insert_one.called
            else []
        )

        response = self._request(
            "post",
            f"/api/courses/{course_id}/quizzes/{quiz_id}/attempts/start",
            {"enrollmentId": str(enrollment["_id"])},
            format="json",
        )

        self.assertEqual(response.status_code, 201)
        saved_attempt = attempts.insert_one.call_args.args[0]
        saved_ids = [question["_id"] for question in saved_attempt["questions"]]
        self.assertTrue(all(isinstance(question_id, ObjectId) for question_id in saved_ids))
        self.assertEqual(len(set(saved_ids)), 5)
        self.assertEqual(
            [question["_id"] for question in response.json()["questions"]],
            [str(question_id) for question_id in saved_ids],
        )
        self.assertEqual(saved_attempt["timeLimitMinutes"], 12)
        self.assertEqual(response.json()["attempt"]["timeLimitMinutes"], 12)

    def test_quiz_start_uses_french_question_set_for_french_students(self):
        course_id, quiz_id = ObjectId(), ObjectId()
        enrollment = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
        }
        english_question = {
            "prompt": "Which process changes liquid to vapor?",
            "options": ["Condensation", "Evaporation"],
            "correctOptionIndices": [1],
            "explanation": "Evaporation changes liquid into vapor.",
        }
        french_question = {
            "prompt": "Quel processus transforme un liquide en vapeur ?",
            "options": ["La condensation", "L’évaporation"],
            "correctOptionIndices": [1],
            "explanation": "L’évaporation transforme un liquide en vapeur.",
        }
        course = {
            "_id": course_id,
            "quizzes": [{
                "_id": quiz_id,
                "questions": [english_question],
                "questionsByLanguage": {"fr": [french_question]},
            }],
        }
        self._collection("enrollments").find_one.return_value = enrollment
        self._collection("courses").find_one.return_value = course
        attempts = self._collection("quiz_attempts")
        attempts.insert_one.return_value.inserted_id = ObjectId()
        attempts.find.return_value.sort.return_value.limit.side_effect = lambda _limit: (
            [dict(attempts.insert_one.call_args.args[0])]
            if attempts.insert_one.called
            else []
        )

        response = self._request(
            "post",
            f"/api/courses/{course_id}/quizzes/{quiz_id}/attempts/start",
            {"language": "fr"},
            format="json",
        )

        self.assertEqual(response.status_code, 201)
        self.assertEqual(
            response.json()["questions"][0]["prompt"],
            french_question["prompt"],
        )
        self.assertEqual(
            response.json()["questions"][0]["options"],
            french_question["options"],
        )
        self.assertEqual(
            response.json()["questions"][0]["explanation"],
            french_question["explanation"],
        )
        self.assertNotIn("correctOptionIndices", response.json()["questions"][0])
        self.assertEqual(
            attempts.insert_one.call_args.args[0]["questions"][0]["correctOptionIndices"],
            [1],
        )

    def test_quiz_start_defaults_to_30_minutes_and_reuses_the_saved_deadline(self):
        course_id, quiz_id = ObjectId(), ObjectId()
        enrollment = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
        }
        self._collection("enrollments").find_one.return_value = enrollment
        self._collection("courses").find_one.return_value = {
            "_id": course_id,
            "quizzes": [{
                "_id": quiz_id,
                "questions": [{
                    "prompt": "Question",
                    "options": ["A", "B"],
                    "correctOptionIndices": [0],
                }],
            }],
        }
        attempts = self._collection("quiz_attempts")
        attempts.insert_one.return_value.inserted_id = ObjectId()
        attempts.find.return_value.sort.return_value.limit.side_effect = lambda _limit: (
            [dict(attempts.insert_one.call_args.args[0])]
            if attempts.insert_one.called
            else []
        )

        start_url = f"/api/courses/{course_id}/quizzes/{quiz_id}/attempts/start"
        started = self._request("post", start_url, {}, format="json")

        self.assertEqual(started.status_code, 201)
        saved = attempts.insert_one.call_args.args[0]
        self.assertEqual(saved["timeLimitMinutes"], 30)
        self.assertEqual(saved["durationSeconds"], 1800)
        self.assertEqual(saved["deadlineAt"] - saved["startedAt"], timedelta(seconds=1800))

        resumed = self._request("post", start_url, {}, format="json")

        self.assertEqual(resumed.status_code, 200)
        self.assertEqual(resumed.json()["attempt"]["_id"], started.json()["attempt"]["_id"])
        self.assertEqual(resumed.json()["attempt"]["deadlineAt"], started.json()["attempt"]["deadlineAt"])
        self.assertEqual(attempts.insert_one.call_count, 1)

    def test_expired_quiz_status_submits_saved_answers_and_preserves_a_failed_retake(self):
        course_id, quiz_id, attempt_id = ObjectId(), ObjectId(), ObjectId()
        first_question_id, second_question_id = ObjectId(), ObjectId()
        enrollment = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
        }
        questions = [
            {
                "_id": first_question_id,
                "prompt": "Question one",
                "options": ["Correct", "Incorrect"],
                "correctOptionIndices": [0],
                "marks": 1,
            },
            {
                "_id": second_question_id,
                "prompt": "Question two",
                "options": ["Incorrect", "Correct"],
                "correctOptionIndices": [1],
                "marks": 1,
            },
        ]
        course = {
            "_id": course_id,
            "title": "Timed quiz course",
            "quizzes": [{
                "_id": quiz_id,
                "title": "Timed quiz",
                "maxAttempts": 2,
                "timeLimitMinutes": 1,
                "questions": questions,
            }],
        }

        class FrozenDateTime(datetime):
            current = datetime(2026, 12, 6, 9, 31, tzinfo=timezone.utc)

            @classmethod
            def now(cls, tz=None):
                return cls.current if tz else cls.current.replace(tzinfo=None)

        deadline = FrozenDateTime.current - timedelta(seconds=1)
        attempt = {
            "_id": attempt_id,
            "studentId": str(self.user_id),
            "courseId": str(course_id),
            "quizId": str(quiz_id),
            "enrollmentId": str(enrollment["_id"]),
            "status": "started",
            "startedAt": deadline - timedelta(seconds=59),
            "createdAt": deadline - timedelta(seconds=59),
            "timeLimitMinutes": 1,
            "durationSeconds": 60,
            "deadlineAt": deadline,
            "passingPercentage": 70,
            "policyCycleId": "active-cycle",
            "questions": questions,
            "answers": [{
                "questionId": str(first_question_id),
                "selectedOptionIndices": [0],
            }],
        }
        self._collection("enrollments").find_one.return_value = enrollment
        self._collection("courses").find_one.return_value = course
        attempts = self._collection("quiz_attempts")
        attempt_state = {"attempts": [attempt]}
        attempts.find.return_value.sort.return_value.limit.side_effect = lambda _limit: [
            dict(item) for item in attempt_state["attempts"]
        ]
        attempts.find_one.side_effect = lambda _query: dict(attempt_state["attempts"][-1])

        def update_attempt(_query, update, **_kwargs):
            attempt_state["attempts"][-1].update(update["$set"])
            return dict(attempt_state["attempts"][-1])

        def insert_attempt(document):
            attempt_state["attempts"].append(dict(document))
            return SimpleNamespace(inserted_id=document["_id"])

        attempts.find_one_and_update.side_effect = update_attempt
        attempts.insert_one.side_effect = insert_attempt
        policy_id = f"{self.user_id}:{course_id}:{quiz_id}"
        self._collection("quiz_attempt_policies")._documents[policy_id] = {
            "_id": policy_id,
            "studentId": str(self.user_id),
            "courseId": str(course_id),
            "quizId": str(quiz_id),
            "cycleId": "active-cycle",
            "completedAttempts": 0,
            "completedAttemptIds": [],
            "lockedUntil": None,
            "activeAttemptId": str(attempt_id),
        }

        status_url = f"/api/courses/{course_id}/quizzes/{quiz_id}/attempts/status"
        with (
            patch("student_api.views.datetime", FrozenDateTime),
            patch("student_api.views.refresh_course_progress", return_value={"percentage": 50}),
            patch("student_api.views._is_hustler_user", return_value=False),
        ):
            expired = self._request("get", status_url)

        self.assertEqual(expired.status_code, 200)
        result = expired.json()["attempt"]
        self.assertEqual(result["status"], "submitted")
        self.assertEqual(result["submissionReason"], "time_expired")
        self.assertEqual(result["scorePercentage"], 50)
        self.assertFalse(result["passed"])
        self.assertEqual(
            result["answers"],
            [
                {
                    "questionId": str(first_question_id),
                    "selectedOptionIndices": [0],
                    "correctOptionIndices": [0],
                },
                {
                    "questionId": str(second_question_id),
                    "selectedOptionIndices": [],
                    "correctOptionIndices": [1],
                },
            ],
        )
        self.assertEqual(expired.json()["quizStatus"]["attemptsRemaining"], 1)

        FrozenDateTime.current += timedelta(seconds=5)
        with (
            patch("student_api.views.datetime", FrozenDateTime),
            patch("student_api.views.refresh_course_progress", return_value={"percentage": 50}),
            patch("student_api.views._is_hustler_user", return_value=False),
        ):
            retake = self._request(
                "post",
                f"/api/courses/{course_id}/quizzes/{quiz_id}/attempts/start",
                {},
                format="json",
            )

        self.assertEqual(retake.status_code, 201)
        self.assertNotEqual(retake.json()["attempt"]["_id"], str(attempt_id))
        self.assertEqual(retake.json()["attempt"]["durationSeconds"], 60)
        self.assertEqual(len(attempt_state["attempts"]), 2)
        self.assertEqual(attempt_state["attempts"][0]["status"], "submitted")
        retake_started_at = datetime.fromisoformat(
            retake.json()["attempt"]["startedAt"].replace("Z", "+00:00")
        )
        retake_deadline = datetime.fromisoformat(
            retake.json()["attempt"]["deadlineAt"].replace("Z", "+00:00")
        )
        self.assertEqual(retake_deadline - retake_started_at, timedelta(seconds=60))

        FrozenDateTime.current += timedelta(seconds=61)
        with (
            patch("student_api.views.datetime", FrozenDateTime),
            patch("student_api.views.refresh_course_progress", return_value={"percentage": 50}),
            patch("student_api.views._is_hustler_user", return_value=False),
        ):
            expired_retake = self._request(
                "post",
                f"/api/courses/{course_id}/quizzes/{quiz_id}/attempts/{retake.json()['attempt']['_id']}/submit",
                {
                    "answers": [
                        {"questionId": str(first_question_id), "selectedOptionIndices": [0]},
                        {"questionId": str(second_question_id), "selectedOptionIndices": [1]},
                    ],
                },
                format="json",
            )

        self.assertEqual(expired_retake.status_code, 200)
        expired_answers = expired_retake.json()["attempt"]["answers"]
        self.assertEqual([answer["selectedOptionIndices"] for answer in expired_answers], [[], []])
        self.assertEqual(expired_retake.json()["attempt"]["scorePercentage"], 0)
        self.assertEqual(expired_retake.json()["attempt"]["submissionReason"], "time_expired")
        self.assertTrue(all(item["status"] == "submitted" for item in attempt_state["attempts"]))
        submission_updates = attempts.find_one_and_update.call_count
        duplicate_submission = self._request(
            "post",
            f"/api/courses/{course_id}/quizzes/{quiz_id}/attempts/{retake.json()['attempt']['_id']}/submit",
            {"answers": []},
            format="json",
        )
        self.assertEqual(duplicate_submission.status_code, 404)
        self.assertEqual(attempts.find_one_and_update.call_count, submission_updates)

    def test_quiz_policy_counts_only_completed_attempts_and_resets_after_24_hours(self):
        from student_api.views import (
            QUIZ_ATTEMPT_LOCK_DURATION,
            _quiz_attempt_policy,
            _quiz_policy_key,
            _record_completed_quiz_attempt,
            _quiz_status,
        )

        course_id, quiz_id = ObjectId(), ObjectId()
        user = SimpleNamespace(id=str(self.user_id))
        now = datetime.now(timezone.utc)
        policy_id = _quiz_policy_key(user, course_id, quiz_id)
        policies = self._collection("quiz_attempt_policies")
        policies._documents[policy_id] = {
            "_id": policy_id,
            "studentId": user.id,
            "courseId": str(course_id),
            "quizId": str(quiz_id),
            "cycleId": "attempt-cycle",
            "completedAttempts": 0,
            "completedAttemptIds": [],
            "lockedUntil": None,
            "activeAttemptId": None,
        }

        with patch("student_api.views.collection", side_effect=self._collection):
            completed = []
            for index in range(3):
                attempt = {"_id": ObjectId(), "status": "submitted"}
                completed.append(attempt)
                policy = _record_completed_quiz_attempt(
                    user,
                    course_id,
                    quiz_id,
                    attempt,
                    now + timedelta(minutes=index),
                )
                self.assertEqual(policy["completedAttempts"], index + 1)

            expected_lock = now + timedelta(minutes=2) + QUIZ_ATTEMPT_LOCK_DURATION
            self.assertEqual(policy["lockedUntil"], expected_lock)
            duplicate = _record_completed_quiz_attempt(
                user,
                course_id,
                quiz_id,
                completed[-1],
                now + timedelta(minutes=3),
            )
            self.assertEqual(duplicate["completedAttempts"], 3)

            status_data, _ = _quiz_status(user, course_id, quiz_id, {"passingPercentage": 70})
            self.assertEqual(status_data["attemptsUsed"], 3)
            self.assertEqual(status_data["attemptsRemaining"], 0)
            self.assertEqual(status_data["lockedUntil"], expected_lock)

            self._collection("courses").find_one.return_value = {
                "_id": course_id,
                "quizzes": [{
                    "_id": quiz_id,
                    "passingPercentage": 70,
                    "questions": [{
                        "_id": ObjectId(),
                        "options": ["A", "B"],
                        "correctOptionIndices": [0],
                    }],
                }],
            }
            self._collection("enrollments").find_one.return_value = {
                "_id": ObjectId(),
                "studentId": user.id,
                "courseId": str(course_id),
            }
            locked_start = self._request(
                "post",
                f"/api/courses/{course_id}/quizzes/{quiz_id}/attempts/start",
                {},
                format="json",
            )
            self.assertEqual(locked_start.status_code, 423)
            self._collection("quiz_attempts").insert_one.assert_not_called()

            expired = _quiz_attempt_policy(
                user,
                course_id,
                quiz_id,
                attempts=[],
                now=expected_lock + timedelta(seconds=1),
            )
            self.assertEqual(expired["completedAttempts"], 0)
            self.assertIsNone(expired["lockedUntil"])
            self.assertNotEqual(expired["cycleId"], "attempt-cycle")
            reset_start = self._request(
                "post",
                f"/api/courses/{course_id}/quizzes/{quiz_id}/attempts/start",
                {},
                format="json",
            )
            self.assertEqual(reset_start.status_code, 201)

            another_user = SimpleNamespace(id=str(ObjectId()))
            another_policy = _quiz_attempt_policy(
                another_user,
                course_id,
                quiz_id,
                attempts=[],
                now=now,
            )
            self.assertEqual(another_policy["completedAttempts"], 0)
            self.assertNotEqual(another_policy["_id"], policy_id)

    def test_another_hustler_cannot_submit_an_owned_attempt(self):
        course_id, quiz_id, attempt_id = ObjectId(), ObjectId(), ObjectId()
        other_user_id = ObjectId()
        other_user = {
            **self.user_document,
            "_id": other_user_id,
            "email": "another-learner@example.com",
            "accountType": "hustler",
        }
        token = jwt.encode(
            {"sub": str(other_user_id), "role": "student", "type": "access"},
            settings.SECRET_KEY,
            algorithm="HS256",
        )
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")
        self.auth_users.find_one.return_value = other_user
        self._collection("courses").find_one.return_value = {
            "_id": course_id,
            "quizzes": [{"_id": quiz_id, "passingPercentage": 70, "questions": []}],
        }
        self._collection("enrollments").find_one.return_value = {
            "_id": ObjectId(),
            "studentId": str(other_user_id),
            "courseId": str(course_id),
        }
        attempts = self._collection("quiz_attempts")
        attempts.find_one.return_value = None

        response = self._request(
            "post",
            f"/api/courses/{course_id}/quizzes/{quiz_id}/attempts/{attempt_id}/submit",
            {"answers": []},
            format="json",
        )

        self.assertEqual(response.status_code, 404)
        attempt_query = attempts.find_one.call_args.args[0]
        student_filter = attempt_query["$and"][0]["$or"]
        self.assertTrue(any(item.get("studentId") == str(other_user_id) for item in student_filter))

    def test_five_question_quiz_saves_independently_and_grades_admin_marks(self):
        course_id, quiz_id = ObjectId(), ObjectId()
        enrollment = {"_id": ObjectId(), "studentId": str(self.user_id), "courseId": str(course_id)}
        correct_indices = [0, 1, 2, 3, 3]
        marks = [1, 2, 3, 4, 5]
        course = {
            "_id": course_id,
            "quizzes": [{
                "_id": quiz_id,
                "passingPercentage": 70,
                "questions": [{
                    "prompt": f"Question {index + 1}",
                    "type": "multiple-choice",
                    "options": ["A", "B", "C", "D"],
                    "correctOptionIndices": [correct_indices[index]],
                    "marks": marks[index],
                } for index in range(5)],
            }],
        }
        self._collection("enrollments").find_one.return_value = enrollment
        self._collection("courses").find_one.return_value = course
        attempts = self._collection("quiz_attempts")
        attempt_state = {}
        attempts.find.return_value.sort.return_value.limit.side_effect = lambda _limit: (
            [dict(attempt_state["attempt"])] if attempt_state.get("attempt") else []
        )

        def insert_attempt(document):
            attempt_state["attempt"] = dict(document)
            return SimpleNamespace(inserted_id=document["_id"])

        attempts.insert_one.side_effect = insert_attempt
        attempts.find_one.side_effect = lambda _query: dict(attempt_state["attempt"])

        def update_attempt(_query, update, **_kwargs):
            current = dict(attempt_state["attempt"])
            if "$push" in update:
                current["answers"] = [
                    *current.get("answers", []),
                    update["$push"]["answers"],
                ]
            if "$set" in update:
                current.update(update["$set"])
            attempt_state["attempt"] = current
            return dict(current)

        attempts.find_one_and_update.side_effect = update_attempt

        start = self._request(
            "post",
            f"/api/courses/{course_id}/quizzes/{quiz_id}/attempts/start",
            {"enrollmentId": str(enrollment["_id"])},
            format="json",
        )
        self.assertEqual(start.status_code, 201)
        questions = start.json()["questions"]
        self.assertEqual(len({question["_id"] for question in questions}), 5)
        self.assertTrue(all("correctOptionIndices" not in question for question in questions))
        selections = [0, 1, 2, 3, 0]
        policy_id = f"{self.user_id}:{course_id}:{quiz_id}"

        unsaved_submission = self._request(
            "post",
            f"/api/courses/{course_id}/quizzes/{quiz_id}/attempts/{start.json()['attempt']['_id']}/submit",
            {"answers": [
                {"questionId": question["_id"], "selectedOptionIndices": [selected_index]}
                for question, selected_index in zip(questions, selections)
            ]},
            format="json",
        )
        self.assertEqual(unsaved_submission.status_code, 409)
        self.assertEqual(
            unsaved_submission.json()["message"],
            "Save answers for Questions 1, 2, 3, 4, 5 before submitting the quiz.",
        )

        for question_index in [4, 1, 3, 0, 2]:
            question = questions[question_index]
            selected_index = selections[question_index]
            saved = self._request(
                "patch",
                f"/api/courses/{course_id}/quizzes/{quiz_id}/attempts/{start.json()['attempt']['_id']}/answers",
                {"questionId": question["_id"], "selectedOptionIndices": [selected_index]},
                format="json",
            )
            self.assertEqual(saved.status_code, 200)
            self.assertEqual(saved.json()["attempt"]["status"], "started")
            self.assertNotIn("scorePercentage", saved.json()["attempt"])
            self.assertEqual(
                self._collection("quiz_attempt_policies")._documents[policy_id]["completedAttempts"],
                0,
            )

        saved_answers = attempt_state["attempt"]["answers"]
        self.assertEqual(len(saved_answers), 5)
        self.assertEqual(len({answer["questionId"] for answer in saved_answers}), 5)
        self.assertEqual(
            {answer["questionId"]: answer["selectedOptionIndices"] for answer in saved_answers},
            {question["_id"]: [selected] for question, selected in zip(questions, selections)},
        )

        resumed = self._request(
            "post",
            f"/api/courses/{course_id}/quizzes/{quiz_id}/attempts/start",
            {"enrollmentId": str(enrollment["_id"])},
            format="json",
        )
        self.assertEqual(resumed.status_code, 200)
        self.assertEqual(
            {answer["questionId"]: answer["selectedOptionIndices"] for answer in resumed.json()["attempt"]["answers"]},
            {question["_id"]: [selected] for question, selected in zip(questions, selections)},
        )

        with patch("student_api.views.create_student_notification") as create_notification:
            submission = self._request(
                "post",
                f"/api/courses/{course_id}/quizzes/{quiz_id}/attempts/{start.json()['attempt']['_id']}/submit",
                {"answers": [
                    {"questionId": question["_id"], "selectedOptionIndices": [selected_index]}
                    for question, selected_index in zip(questions, selections)
                ]},
                format="json",
            )
        self.assertEqual(submission.status_code, 200)
        result = submission.json()["attempt"]
        self.assertEqual(result["earnedPoints"], 10)
        self.assertEqual(result["totalPoints"], 15)
        self.assertEqual(result["scorePercentage"], 66.67)
        self.assertEqual(result["correctAnswers"], 4)
        self.assertEqual(result["incorrectAnswers"], 1)
        self.assertFalse(result["passed"])
        self.assertEqual(result["passingPercentage"], 70)
        self.assertEqual(create_notification.call_args.kwargs["notification_type"], "quiz_result")
        self.assertEqual(create_notification.call_args.kwargs["recipient_id"], str(self.user_id))
        self.assertEqual(
            self._collection("quiz_attempt_policies")._documents[policy_id]["completedAttempts"],
            1,
        )

    def test_quiz_answer_is_saved_to_its_question_without_duplicates(self):
        course_id, quiz_id, attempt_id, question_id = (ObjectId() for _ in range(4))
        enrollment = {"_id": ObjectId(), "studentId": str(self.user_id), "courseId": str(course_id)}
        started_at = datetime.now(timezone.utc)
        course = {
            "_id": course_id,
            "quizzes": [{"_id": quiz_id, "passingPercentage": 70, "questions": [{
                "_id": question_id,
                "type": "multiple-choice",
                "options": ["A", "B", "C", "D"],
                "correctOptionIndices": [1],
            }]}],
        }
        attempt = {
            "_id": attempt_id,
            "studentId": str(self.user_id),
            "courseId": str(course_id),
            "quizId": str(quiz_id),
            "status": "started",
            "startedAt": started_at,
            "timeLimitMinutes": 30,
            "durationSeconds": 1800,
            "deadlineAt": started_at + timedelta(seconds=1800),
            "policyCycleId": "active-cycle",
            "questions": course["quizzes"][0]["questions"],
            "answers": [],
        }
        updated_attempt = {
            **attempt,
            "answers": [{"questionId": str(question_id), "selectedOptionIndices": [2]}],
        }
        self._collection("enrollments").find_one.return_value = enrollment
        self._collection("courses").find_one.return_value = course
        attempts = self._collection("quiz_attempts")
        attempts.find_one.return_value = attempt
        attempts.find.return_value.sort.return_value.limit.return_value = [attempt]
        attempts.find_one_and_update.return_value = updated_attempt
        policy_id = f"{self.user_id}:{course_id}:{quiz_id}"
        self._collection("quiz_attempt_policies")._documents[policy_id] = {
            "_id": policy_id,
            "studentId": str(self.user_id),
            "courseId": str(course_id),
            "quizId": str(quiz_id),
            "cycleId": "active-cycle",
            "completedAttempts": 0,
            "completedAttemptIds": [],
            "lockedUntil": None,
            "activeAttemptId": str(attempt_id),
        }

        response = self._request(
            "patch",
            f"/api/courses/{course_id}/quizzes/{quiz_id}/attempts/{attempt_id}/answers",
            {"questionId": str(question_id), "selectedOptionIndices": [2]},
            format="json",
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["answer"], {
            "questionId": str(question_id),
            "selectedOptionIndices": [2],
        })
        update = attempts.find_one_and_update.call_args.args[1]
        self.assertEqual(update["$push"]["answers"]["questionId"], str(question_id))
        self.assertEqual(update["$push"]["answers"]["selectedOptionIndices"], [2])
        self.assertNotIn("$addToSet", update)

        attempts.find_one.return_value = updated_attempt
        attempts.find_one_and_update.return_value = {
            **attempt,
            "answers": [{"questionId": str(question_id), "selectedOptionIndices": [3]}],
        }
        changed_response = self._request(
            "patch",
            f"/api/courses/{course_id}/quizzes/{quiz_id}/attempts/{attempt_id}/answers",
            {"questionId": str(question_id), "selectedOptionIndices": [3]},
            format="json",
        )
        self.assertEqual(changed_response.status_code, 200)
        update_existing = attempts.find_one_and_update.call_args.args[1]
        self.assertEqual(update_existing["$set"]["answers.$.selectedOptionIndices"], [3])
        self.assertNotIn("$push", update_existing)

    def test_quiz_attempt_withholds_answers_until_submission(self):
        course_id = ObjectId()
        quiz_id = ObjectId()
        question_id = ObjectId()
        enrollment = {"_id": ObjectId(), "studentId": str(self.user_id), "courseId": str(course_id)}
        course = {
            "_id": course_id,
            "quizzes": [{
                "_id": quiz_id,
                "title": "Quiz",
                "passingPercentage": 100,
                "questions": [{
                    "_id": question_id,
                    "prompt": "Choose the right answer",
                    "options": ["Wrong", "Right"],
                    "correctOptionIndex": 1,
                    "marks": 2,
                }],
            }],
        }
        self._collection("enrollments").find_one.return_value = enrollment
        self._collection("courses").find_one.return_value = course
        attempts = self._collection("quiz_attempts")
        attempt_state = {}
        attempts.find.return_value.sort.return_value.limit.side_effect = lambda _limit: (
            [dict(attempt_state["attempt"])] if attempt_state.get("attempt") else []
        )

        def insert_attempt(document):
            attempt_state["attempt"] = dict(document)
            return SimpleNamespace(inserted_id=document["_id"])

        attempts.insert_one.side_effect = insert_attempt

        start = self._request(
            "post",
            f"/api/courses/{course_id}/quizzes/{quiz_id}/attempts/start",
            {"enrollmentId": str(enrollment["_id"])},
            format="json",
        )

        self.assertEqual(start.status_code, 201)
        self.assertNotIn("correctOptionIndices", start.json()["questions"][0])

        saved_attempt = dict(attempt_state["attempt"])
        attempt_id = saved_attempt["_id"]
        question_id = saved_attempt["questions"][0]["_id"]
        answer_saved_attempt = {
            **saved_attempt,
            "answers": [{
                "questionId": str(question_id),
                "selectedOptionIndices": [1],
            }],
        }
        updated_attempt = {
            **answer_saved_attempt,
            "status": "submitted",
            "answers": [{
                "questionId": str(question_id),
                "selectedOptionIndices": [1],
                "correctOptionIndices": [1],
            }],
            "earnedPoints": 2,
            "totalPoints": 2,
            "scorePercentage": 100,
            "correctAnswers": 1,
            "incorrectAnswers": 0,
            "passed": True,
        }
        attempt_state["attempt"] = saved_attempt
        attempts.find_one.return_value = saved_attempt

        def update_attempt(_query, update, **_kwargs):
            if update["$set"].get("status") == "submitted":
                attempt_state["attempt"] = updated_attempt
                return updated_attempt
            attempt_state["attempt"] = answer_saved_attempt
            return answer_saved_attempt

        attempts.find_one_and_update.side_effect = update_attempt

        duplicate_submission_update_count = attempts.find_one_and_update.call_count

        duplicate_submission = self._request(
            "post",
            f"/api/courses/{course_id}/quizzes/{quiz_id}/attempts/{attempt_id}/submit",
            {
                "answers": [
                    {"questionId": str(question_id), "selectedOptionIndices": [1]},
                    {"questionId": str(question_id), "selectedOptionIndices": [0]},
                ],
            },
            format="json",
        )
        self.assertEqual(duplicate_submission.status_code, 400)
        self.assertEqual(attempts.find_one_and_update.call_count, duplicate_submission_update_count)

        unsaved_submission = self._request(
            "post",
            f"/api/courses/{course_id}/quizzes/{quiz_id}/attempts/{attempt_id}/submit",
            {
                "answers": [{
                    "questionId": str(question_id),
                    "selectedOptionIndices": [1],
                }],
            },
            format="json",
        )
        self.assertEqual(unsaved_submission.status_code, 409)
        self.assertEqual(attempts.find_one_and_update.call_count, duplicate_submission_update_count)

        answer_save = self._request(
            "patch",
            f"/api/courses/{course_id}/quizzes/{quiz_id}/attempts/{attempt_id}/answers",
            {"questionId": str(question_id), "selectedOptionIndices": [1]},
            format="json",
        )
        self.assertEqual(answer_save.status_code, 200)
        attempts.find_one.return_value = answer_saved_attempt

        submission = self._request(
            "post",
            f"/api/courses/{course_id}/quizzes/{quiz_id}/attempts/{attempt_id}/submit",
            {
                "answers": [{
                    "questionId": str(question_id),
                    "selectedOptionIndices": [1],
                }],
            },
            format="json",
        )

        self.assertEqual(submission.status_code, 200)
        self.assertEqual(submission.json()["attempt"]["answers"][0]["correctOptionIndices"], [1])
        self.assertEqual(submission.json()["attempt"]["correctAnswers"], 1)
        self.assertEqual(submission.json()["attempt"]["earnedPoints"], 2)
        self.assertEqual(submission.json()["attempt"]["totalPoints"], 2)
        self.assertEqual(submission.json()["attempt"]["scorePercentage"], 100)
        self.assertTrue(submission.json()["attempt"]["passed"])
        policy_id = f"{self.user_id}:{course_id}:{quiz_id}"
        self.assertEqual(
            self._collection("quiz_attempt_policies")._documents[policy_id]["completedAttempts"],
            1,
        )

    def test_student_api_error_routes_return_json_not_html(self):
        object_id = "000000000000000000000001"
        requests = [
            ("patch", f"/api/enrollments/{object_id}/progress", {"lessonId": "lesson"}),
            ("post", f"/api/enrollments/{object_id}/learning-activity", {}),
            ("get", f"/api/courses/{object_id}/learning-content", None),
            ("get", f"/api/certificates/{object_id}/pdf", None),
            ("patch", "/api/notifications/read-all", {}),
            ("patch", f"/api/notifications/{object_id}/read", {}),
            ("delete", f"/api/notifications/{object_id}", None),
            ("post", f"/api/courses/{object_id}/assignments/{object_id}/submissions", {}),
            ("post", f"/api/assignment-submissions/{object_id}/human-review-requests", {}),
            ("get", f"/api/assignment-submissions/{object_id}/download", None),
            ("get", f"/api/courses/{object_id}/quizzes/{object_id}/attempts/status", None),
            ("post", f"/api/courses/{object_id}/quizzes/{object_id}/attempts/start", {}),
            ("post", f"/api/courses/{object_id}/quizzes/{object_id}/attempts/{object_id}/submit", {}),
            ("post", f"/api/courses/{object_id}/attention-checks/{object_id}/start", {}),
            ("post", f"/api/courses/{object_id}/attention-checks/{object_id}/submit", {"responseId": object_id}),
            ("get", f"/api/courses/{object_id}/resources/{object_id}/file", None),
        ]
        for method, path, body in requests:
            with self.subTest(method=method, path=path):
                if body is None:
                    response = self._request(method, path)
                else:
                    response = self._request(method, path, body, format="json")
                self.assertFalse(response["Content-Type"].startswith("text/html"))
                self.assertIn(response.status_code, {200, 400, 404, 405, 410})

    def test_student_can_view_and_download_cloudinary_pdf_securely(self):
        course_id = ObjectId()
        public_id = "aihustle-lms/course_resource/lesson-guide.pdf"
        version = 1785401200
        resource = {
            "publicId": public_id,
            "resourceType": "raw",
            "format": "pdf",
            "version": version,
            "originalName": "Lesson Guide.pdf",
        }
        course = {"_id": course_id, "resources": [resource]}
        self._collection("courses").find_one.return_value = course
        self._collection("enrollments").find_one.return_value = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
        }

        class CloudinaryPdfResponse(io.BytesIO):
            def __init__(self):
                super().__init__(b"%PDF-1.7\noriginal document")
                self.headers = SimpleNamespace(
                    get_content_type=lambda: "application/pdf",
                )

        with (
            patch("student_api.views.is_cloudinary_delivery_url", return_value=True),
            patch("student_api.views.configure_cloudinary") as configure,
            patch("student_api.views.private_download_url", return_value="https://api.cloudinary.com/signed-download") as sign_download,
            patch("student_api.views.urllib.request.urlopen", side_effect=lambda *_args, **_kwargs: CloudinaryPdfResponse()) as cloudinary_download,
        ):
            for delivery_type in ("upload", "authenticated"):
                resource["url"] = (
                    "https://res.cloudinary.com/test-cloud/raw/"
                    f"{delivery_type}/v{version}/{public_id}"
                )
                for download in (False, True):
                    query = (
                        f"?publicId=aihustle-lms%2Fcourse_resource%2Flesson-guide.pdf"
                        f"{'&download=true' if download else ''}"
                    )
                    with self.subTest(delivery_type=delivery_type, download=download):
                        response = self._request(
                            "get",
                            f"/api/courses/{course_id}/resources/file/file{query}",
                        )

                        self.assertEqual(response.status_code, 200)
                        self.assertEqual(response["Content-Type"], "application/pdf")
                        self.assertEqual(
                            response["Content-Disposition"].split(";", 1)[0],
                            "attachment" if download else "inline",
                        )
                        self.assertIn('filename="Lesson Guide.pdf"', response["Content-Disposition"])
                        self.assertEqual(b"".join(response.streaming_content), b"%PDF-1.7\noriginal document")

            self.assertEqual(cloudinary_download.call_count, 4)
            self.assertEqual(sign_download.call_count, 4)
            self.assertTrue(configure.called)
            for call, expected_type in zip(sign_download.call_args_list, ("upload", "upload", "authenticated", "authenticated")):
                self.assertEqual(call.args, (public_id, "pdf"))
                self.assertEqual(call.kwargs["resource_type"], "raw")
                self.assertEqual(call.kwargs["type"], expected_type)
                self.assertFalse(call.kwargs["attachment"])

    def test_student_can_create_an_enrollment_for_a_published_course(self):
        course_id = ObjectId()
        course = {
            "_id": course_id,
            "title": "Published course",
            "status": "published",
            "published": False,
            "isPublished": False,
            "is_published": False,
        }
        self._collection("courses").find_one.return_value = course
        enrollment_collection = self._collection("enrollments")
        enrollment_collection.insert_one.return_value.inserted_id = ObjectId()

        with patch("student_api.views.create_student_notification") as create_notification:
            response = self._request(
                "post",
                "/api/enrollments",
                {"courseId": str(course_id)},
                format="json",
            )

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["enrollment"]["status"], "in-progress")
        self.assertEqual(response.json()["enrollment"]["courseId"]["title"], "Published course")
        self.assertEqual(enrollment_collection.insert_one.call_count, 1)
        self.assertEqual(create_notification.call_args.kwargs["notification_type"], "course_assigned")
        self.assertEqual(create_notification.call_args.kwargs["recipient_id"], str(self.user_id))

    def test_student_progress_updates_only_owned_course_lessons(self):
        course_id = ObjectId()
        lesson_id = ObjectId()
        enrollment = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
            "completedLessonIds": [],
            "startedLessonIds": [],
            "lessonPlaybackPositions": {},
            "lessonWatchedPositions": {},
        }
        course = {
            "_id": course_id,
            "modules": [{"lessons": [{"_id": lesson_id}]}],
        }
        self._collection("enrollments").find_one.return_value = enrollment
        self._collection("courses").find_one.return_value = course
        self._collection("enrollments").find_one_and_update.return_value = {
            **enrollment,
            "lessonPlaybackPositions": {str(lesson_id): 12},
            "lessonWatchedPositions": {str(lesson_id): 12},
            "startedLessonIds": [str(lesson_id)],
        }

        response = self._request(
            "patch",
            f"/api/enrollments/{enrollment['_id']}/progress",
            {"lessonId": str(lesson_id), "positionSeconds": 12, "started": True},
            format="json",
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["maxPositionSeconds"], 12)
        self.assertEqual(
            self._collection("enrollments").find_one_and_update.call_count,
            1,
        )

    def test_enrollment_read_recalculates_and_persists_pending_assignment_progress(self):
        self.user_document["accountType"] = "college"
        self.user_document["studentType"] = "college"
        course_id, lesson_id, assignment_id = ObjectId(), ObjectId(), ObjectId()
        enrollment = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
            "status": "completed",
            "courseProgress": 100,
            "completedLessonIds": [str(lesson_id)],
            "startedLessonIds": [str(lesson_id)],
        }
        course = {
            "_id": course_id,
            "modules": [{"lessons": [{"_id": lesson_id}]}],
            "assignments": [{"_id": assignment_id}],
        }
        pending_submission = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
            "assignmentId": str(assignment_id),
            "status": "submitted",
            "reviewStatus": "pending",
        }

        enrollment_collection = self._collection("enrollments")
        enrollment_collection.find.return_value.limit.return_value = [enrollment]
        self._collection("courses").find_one.return_value = course
        self._collection("submissions").find.return_value.limit.return_value = [pending_submission]

        response = self._request("get", "/api/enrollments")

        self.assertEqual(response.status_code, 200)
        refreshed = response.json()["enrollments"][0]
        self.assertEqual(refreshed["courseProgress"], 50)
        self.assertEqual(refreshed["status"], "in-progress")
        enrollment_collection.update_one.assert_called_once_with(
            {"_id": enrollment["_id"]},
            {"$set": {"courseProgress": 50, "status": "in-progress"}},
        )

    def test_learning_summary_does_not_count_pending_assignment_course_as_completed(self):
        self.user_document["accountType"] = "college"
        self.user_document["studentType"] = "college"
        course_id, lesson_id, assignment_id = ObjectId(), ObjectId(), ObjectId()
        enrollment = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
            "status": "completed",
            "courseProgress": 100,
            "completedLessonIds": [str(lesson_id)],
        }
        course = {
            "_id": course_id,
            "modules": [{"lessons": [{"_id": lesson_id}]}],
            "assignments": [{"_id": assignment_id}],
        }
        pending_submission = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
            "assignmentId": str(assignment_id),
            "status": "submitted",
            "reviewStatus": "pending",
        }
        self._collection("enrollments").find.return_value.limit.return_value = [enrollment]
        self._collection("courses").find_one.return_value = course
        self._collection("submissions").find.return_value.limit.return_value = [pending_submission]

        response = self._request("get", "/api/learning/summary")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["summary"]["completedCourses"], 0)

    def test_referral_generation_enforces_the_daily_limit(self):
        codes = self._collection("referral_codes")
        codes.count_documents.side_effect = [5, 5]

        response = self._request(
            "post",
            "/api/referrals/generate",
            {"requestId": "request-1"},
            format="json",
        )

        self.assertEqual(response.status_code, 429)
        codes.insert_one.assert_not_called()

    def test_referral_generation_returns_unique_six_character_code_with_fifteen_day_expiry(self):
        codes = self._collection("referral_codes")
        codes.count_documents.side_effect = [0, 0]
        codes.insert_one.return_value.inserted_id = ObjectId()

        with patch("student_api.views.secrets.choice", side_effect=list("A7K2P9")):
            response = self._request(
                "post",
                "/api/referrals/generate",
                {"requestId": "request-1"},
                format="json",
            )

        self.assertEqual(response.status_code, 201)
        document = codes.insert_one.call_args.args[0]
        self.assertEqual(document["code"], "A7K2P9")
        self.assertRegex(document["code"], r"^[A-Z0-9]{6}$")
        self.assertEqual(document["expiresAt"] - document["createdAt"], timedelta(days=15))
        codes.create_index.assert_called_once_with(
            "code",
            unique=True,
            name="referral_codes_code_unique",
            partialFilterExpression={"code": {"$type": "string"}},
        )

    def test_referral_generation_retries_when_a_code_collides(self):
        codes = self._collection("referral_codes")
        codes.count_documents.side_effect = [0, 0]
        codes.find_one.side_effect = [None, None, {"code": "AAAAAA"}]
        codes.insert_one.side_effect = [
            DuplicateKeyError("duplicate referral code"),
            SimpleNamespace(inserted_id=ObjectId()),
        ]

        with patch(
            "student_api.views.secrets.choice",
            side_effect=list("AAAAAAB1C2D3"),
        ):
            response = self._request(
                "post",
                "/api/referrals/generate",
                {"requestId": "request-1"},
                format="json",
            )

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["code"]["code"], "B1C2D3")
        self.assertEqual(codes.insert_one.call_count, 2)

    def test_referral_generation_rejects_missing_or_non_string_request_ids(self):
        for request_id in (None, 123, {"id": "request-1"}):
            with self.subTest(request_id=request_id):
                response = self._request(
                    "post",
                    "/api/referrals/generate",
                    {"requestId": request_id},
                    format="json",
                )
                self.assertEqual(response.status_code, 400)

    def test_referral_generation_enforces_the_lifetime_limit(self):
        codes = self._collection("referral_codes")
        codes.count_documents.side_effect = [0, 20]

        response = self._request(
            "post",
            "/api/referrals/generate",
            {"requestId": "request-1"},
            format="json",
        )

        self.assertEqual(response.status_code, 429)
        codes.insert_one.assert_not_called()

    def test_referral_validation_requires_six_alphanumeric_characters(self):
        codes = self._collection("referral_codes")
        for value in ("ABCDE", "ABCDEFG", "ABC-12", "ＡＢＣ１２３"):
            with self.subTest(code=value):
                response = self._request(
                    "post",
                    "/api/referrals/validate",
                    {"code": value},
                    format="json",
                )
                self.assertEqual(response.status_code, 400)

        codes.find_one.assert_not_called()

    def test_referral_validation_normalizes_lowercase_six_character_codes(self):
        codes = self._collection("referral_codes")
        codes.find_one.return_value = {
            "code": "A7K2P9",
            "status": "active",
            "expiresAt": datetime.now(timezone.utc) + timedelta(days=1),
        }

        response = self._request(
            "post",
            "/api/referrals/validate",
            {"code": "a7k2p9"},
            format="json",
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"valid": True, "code": "A7K2P9"})

    def test_assignment_pdf_flow_saves_missing_item_id_and_submission_metadata(self):
        course_id = ObjectId()
        course = {
            "_id": course_id,
            "modules": [{
                "contentItems": [{
                    "type": "assignment",
                    "title": "Assignment",
                }],
            }],
        }
        courses = self._collection("courses")
        courses.find_one.return_value = course

        def persist_course_update(_query, update, **_kwargs):
            course.update(update["$set"])
            return dict(course)

        courses.find_one_and_update.side_effect = persist_course_update
        enrollment_id = ObjectId()
        self._collection("enrollments").find_one.return_value = {
            "_id": enrollment_id,
            "studentId": str(self.user_id),
            "courseId": str(course_id),
        }
        submissions = self._collection("submissions")
        content_response = self._request(
            "get",
            f"/api/courses/{course_id}/learning-content",
        )
        self.assertEqual(content_response.status_code, 200)
        assignment_id = content_response.json()["course"]["modules"][0]["contentItems"][0]["_id"]
        self.assertEqual(course["modules"][0]["contentItems"][0]["_id"], ObjectId(assignment_id))
        submission_request_id = ObjectId()
        submissions.insert_one.return_value.inserted_id = submission_request_id
        pdf_bytes = _minimal_pdf_bytes()
        pdf = SimpleUploadedFile(
            "answer.pdf",
            pdf_bytes,
            content_type="application/pdf",
        )
        cloudinary_result = {
            "secure_url": "https://res.cloudinary.com/test-cloud/raw/upload/submission.pdf",
            "public_id": "aihustle-lms/assignment_submission/asset",
            "resource_type": "raw",
            "format": "pdf",
            "bytes": len(pdf_bytes),
        }

        with (
            patch("core.cloudinary_storage.configure_cloudinary"),
            patch("core.cloudinary_storage.uploader.upload", return_value=cloudinary_result) as upload,
            patch("student_api.views.create_student_notification") as create_notification,
        ):
            response = self._request(
                "post",
                f"/api/courses/{course_id}/assignments/{assignment_id}/submissions",
                {"file": pdf, "submissionRequestId": str(submission_request_id)},
                format="multipart",
            )

        self.assertEqual(response.status_code, 201)
        document = submissions.insert_one.call_args.args[0]
        self.assertEqual(document["fileUrl"], cloudinary_result["secure_url"])
        self.assertEqual(document["filePublicId"], cloudinary_result["public_id"])
        self.assertEqual(document["_id"], submission_request_id)
        self.assertEqual(document["status"], "submitted")
        self.assertEqual(create_notification.call_args.kwargs["notification_type"], "assignment_submitted")
        self.assertEqual(create_notification.call_args.kwargs["recipient_id"], str(self.user_id))
        self.assertEqual(document["attemptNumber"], 1)
        self.assertEqual(
            document["deadlineAt"],
            enrollment_id.generation_time + timedelta(days=15),
        )
        self.assertTrue(response.json()["submission"]["attemptState"]["hasPendingGrading"])
        policy_id = f"{self.user_id}:{course_id}:{assignment_id}"
        policy = self._collection("assignment_attempt_policies")._documents[policy_id]
        self.assertEqual(policy["attemptsUsed"], 0)
        self.assertEqual(policy["activeSubmissionId"], str(submission_request_id))
        self.assertNotIn("fileId", document)
        self.assertNotIn("fileContent", document)
        upload.assert_called_once()
        options = upload.call_args.kwargs
        self.assertEqual(options["resource_type"], "raw")
        self.assertTrue(options["folder"].endswith(f"{course_id}/{self.user_id}"))
        self.assertEqual(upload.call_args.args[0].name, "answer.pdf")
        self.assertTrue(pdf_bytes.startswith(b"%PDF-1.4"))

    def test_student_course_content_exposes_admin_review_result(self):
        course_id = ObjectId()
        assignment_id = ObjectId()
        submission_id = ObjectId()
        course = {
            "_id": course_id,
            "title": "Python Fundamentals",
            "modules": [{
                "contentItems": [{
                    "_id": assignment_id,
                    "type": "assignment",
                    "title": "Build a calculator",
                    "points": 100,
                }],
            }],
        }
        self._collection("courses").find_one.return_value = course
        self._collection("enrollments").find_one.return_value = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
        }
        reviewed_submission = {
            "_id": submission_id,
            "studentId": str(self.user_id),
            "courseId": str(course_id),
            "assignmentId": str(assignment_id),
            "status": "approved",
            "reviewStatus": "approved",
            "gradingStatus": "Admin Reviewed",
            "finalMarks": 87,
            "maximumMarks": 100,
            "reviewComment": "Clear and correct solution.",
            "reviewedAt": datetime.now(timezone.utc),
        }
        self._collection("submissions").find.return_value.limit.return_value = [
            reviewed_submission
        ]

        response = self._request(
            "get",
            f"/api/courses/{course_id}/learning-content",
        )

        self.assertEqual(response.status_code, 200)
        student_result = response.json()["assignmentSubmissions"][0]
        self.assertEqual(student_result["reviewStatus"], "approved")
        self.assertEqual(student_result["finalMarks"], 87)
        self.assertEqual(student_result["reviewComment"], "Clear and correct solution.")
        self.assertEqual(
            datetime.fromisoformat(student_result["reviewedAt"].replace("Z", "+00:00")),
            reviewed_submission["reviewedAt"],
        )

    def test_assignment_submission_is_blocked_after_the_enrollment_deadline(self):
        course_id, assignment_id = ObjectId(), ObjectId()
        enrollment = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
            "createdAt": datetime.now(timezone.utc) - timedelta(days=16),
        }
        self._collection("courses").find_one.return_value = {
            "_id": course_id,
            "assignments": [{"_id": assignment_id, "title": "Assignment"}],
        }
        self._collection("enrollments").find_one.return_value = enrollment

        with patch("student_api.views.upload_media") as upload:
            response = self._request(
                "post",
                f"/api/courses/{course_id}/assignments/{assignment_id}/submissions",
                {"file": SimpleUploadedFile("answer.pdf", b"%PDF-1.4 content", "application/pdf")},
                format="multipart",
            )

        self.assertEqual(response.status_code, 410)
        self.assertIn("15-day assignment deadline", response.json()["message"])
        upload.assert_not_called()

    def test_assignment_submission_is_blocked_while_an_admin_review_is_pending(self):
        course_id, assignment_id, pending_id = ObjectId(), ObjectId(), ObjectId()
        now = datetime.now(timezone.utc)
        enrollment = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
            "createdAt": now - timedelta(days=1),
        }
        self._collection("courses").find_one.return_value = {
            "_id": course_id,
            "assignments": [{"_id": assignment_id, "title": "Assignment"}],
        }
        self._collection("enrollments").find_one.return_value = enrollment
        policy_id = f"{self.user_id}:{course_id}:{assignment_id}"
        self._collection("assignment_attempt_policies")._documents[policy_id] = {
            "_id": policy_id,
            "studentId": str(self.user_id),
            "courseId": str(course_id),
            "assignmentId": str(assignment_id),
            "enrollmentAt": enrollment["createdAt"],
            "deadlineAt": enrollment["createdAt"] + timedelta(days=15),
            "cycleNumber": 1,
            "attemptsUsed": 0,
            "failedAttempts": 0,
            "hasPassed": False,
            "lockoutUntil": None,
            "activeSubmissionId": str(pending_id),
        }

        with patch("student_api.views.upload_media") as upload:
            response = self._request(
                "post",
                f"/api/courses/{course_id}/assignments/{assignment_id}/submissions",
                {"file": SimpleUploadedFile("answer.pdf", b"%PDF-1.4 content", "application/pdf")},
                format="multipart",
            )

        self.assertEqual(response.status_code, 409)
        self.assertIn("waiting for Admin review", response.json()["message"])
        upload.assert_not_called()

    def test_expired_cooldown_resets_attempt_cycle_before_the_enrollment_deadline(self):
        course_id, assignment_id = ObjectId(), ObjectId()
        now = datetime.now(timezone.utc)
        enrollment = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
            "createdAt": now - timedelta(days=2),
        }
        self._collection("courses").find_one.return_value = {
            "_id": course_id,
            "assignments": [{"_id": assignment_id, "title": "Assignment"}],
        }
        self._collection("enrollments").find_one.return_value = enrollment
        policy_id = f"{self.user_id}:{course_id}:{assignment_id}"
        self._collection("assignment_attempt_policies")._documents[policy_id] = {
            "_id": policy_id,
            "studentId": str(self.user_id),
            "courseId": str(course_id),
            "assignmentId": str(assignment_id),
            "enrollmentAt": enrollment["createdAt"],
            "deadlineAt": enrollment["createdAt"] + timedelta(days=15),
            "cycleNumber": 1,
            "attemptsUsed": 3,
            "failedAttempts": 3,
            "hasPassed": False,
            "lockoutUntil": now - timedelta(seconds=1),
            "activeSubmissionId": None,
        }
        metadata = {
            "secureUrl": "https://res.cloudinary.com/test-cloud/raw/upload/answer.pdf",
            "publicId": "aihustle-lms/assignment_submission/answer",
            "resourceType": "raw",
            "format": "pdf",
            "bytes": 12,
            "originalName": "answer.pdf",
        }

        with patch("student_api.views.upload_media", return_value=metadata):
            response = self._request(
                "post",
                f"/api/courses/{course_id}/assignments/{assignment_id}/submissions",
                {"file": SimpleUploadedFile("answer.pdf", b"%PDF-1.4 content", "application/pdf")},
                format="multipart",
            )

        self.assertEqual(response.status_code, 201)
        submission = self._collection("submissions").insert_one.call_args.args[0]
        self.assertEqual(submission["attemptNumber"], 1)
        self.assertEqual(submission["attemptCycle"], 2)
        policy = self._collection("assignment_attempt_policies")._documents[policy_id]
        self.assertEqual(policy["attemptsUsed"], 0)
        self.assertEqual(policy["failedAttempts"], 0)
        self.assertEqual(policy["cycleNumber"], 2)
        self.assertEqual(policy["activeSubmissionId"], str(submission["_id"]))

    def test_ai_human_reevaluation_request_is_disabled(self):
        response = self._request(
            "post",
            f"/api/assignment-submissions/{ObjectId()}/human-review-requests",
            {"reasons": ["AI misunderstood the answer."]},
            format="json",
        )

        self.assertEqual(response.status_code, 410)
        self.assertIn("reviewed manually", response.json()["message"])
        self.assertNotIn("submissions", self.collections)

    def test_assignment_submission_retry_returns_existing_record(self):
        course_id = ObjectId()
        assignment_id = ObjectId()
        request_id = ObjectId()
        self._collection("courses").find_one.return_value = {
            "_id": course_id,
            "modules": [{
                "contentItems": [{
                    "_id": assignment_id,
                    "type": "assignment",
                    "title": "Assignment",
                }],
            }],
        }
        self._collection("enrollments").find_one.return_value = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
        }
        submissions = self._collection("submissions")
        stored_submission = {}

        def insert_once(document):
            if stored_submission:
                raise DuplicateKeyError("submission request already saved")
            stored_submission.update(document)
            return SimpleNamespace(inserted_id=document["_id"])

        submissions.insert_one.side_effect = insert_once
        submissions.find_one.side_effect = lambda _query: dict(stored_submission) or None
        first_upload = {
            "secureUrl": "https://res.cloudinary.com/test-cloud/raw/upload/first.pdf",
            "publicId": "aihustle-lms/assignment_submission/first",
            "resourceType": "raw",
            "format": "pdf",
            "bytes": 12,
            "originalName": "answer.pdf",
        }
        retry_upload = {
            **first_upload,
            "secureUrl": "https://res.cloudinary.com/test-cloud/raw/upload/retry.pdf",
            "publicId": "aihustle-lms/assignment_submission/retry",
        }
        pdf_content = b"%PDF-1.4 test document"

        with (
            patch("student_api.views.upload_media", side_effect=[first_upload, retry_upload]) as upload,
            patch("student_api.views.delete_media") as delete_media,
        ):
            first_response = self._request(
                "post",
                f"/api/courses/{course_id}/assignments/{assignment_id}/submissions",
                {
                    "file": SimpleUploadedFile("answer.pdf", pdf_content, "application/pdf"),
                    "submissionRequestId": str(request_id),
                },
                format="multipart",
            )
            retry_response = self._request(
                "post",
                f"/api/courses/{course_id}/assignments/{assignment_id}/submissions",
                {
                    "file": SimpleUploadedFile("answer.pdf", pdf_content, "application/pdf"),
                    "submissionRequestId": str(request_id),
                },
                format="multipart",
            )

        self.assertEqual(first_response.status_code, 201)
        self.assertEqual(retry_response.status_code, 200)
        self.assertEqual(retry_response.json()["submission"]["_id"], str(request_id))
        self.assertEqual(submissions.insert_one.call_count, 1)
        self.assertEqual(stored_submission["_id"], request_id)
        upload.assert_called_once()
        delete_media.assert_not_called()

    def test_assignment_database_failure_returns_json_error_and_cleans_upload(self):
        course_id = ObjectId()
        assignment_id = ObjectId()
        self._collection("courses").find_one.return_value = {
            "_id": course_id,
            "assignments": [{"_id": assignment_id, "title": "Assignment"}],
        }
        self._collection("enrollments").find_one.return_value = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
        }
        self._collection("submissions").insert_one.side_effect = PyMongoError("database unavailable")
        metadata = {
            "secureUrl": "https://res.cloudinary.com/test-cloud/raw/upload/answer.pdf",
            "publicId": "aihustle-lms/assignment_submission/answer",
            "resourceType": "raw",
            "format": "pdf",
            "bytes": 12,
            "originalName": "answer.pdf",
        }

        with (
            patch("student_api.views.upload_media", return_value=metadata),
            patch("student_api.views.delete_media") as delete_media,
        ):
            response = self._request(
                "post",
                f"/api/courses/{course_id}/assignments/{assignment_id}/submissions",
                {"file": SimpleUploadedFile("answer.pdf", b"%PDF-1.4 content", "application/pdf")},
                format="multipart",
            )

        self.assertEqual(response.status_code, 503)
        self.assertIn("could not be saved", response.json()["message"])
        delete_media.assert_called_once_with(metadata["publicId"], "raw")

    @patch(
        "student_api.views.upload_media",
        return_value={
            "secureUrl": "https://res.cloudinary.com/test-cloud/image/upload/avatar.png",
            "publicId": "aihustle-lms/profile_image/user/avatar",
            "resourceType": "image",
            "format": "png",
            "bytes": 12,
            "originalName": "avatar.png",
            "width": 1,
            "height": 1,
        },
    )
    def test_profile_avatar_upload_updates_user_cloudinary_fields(self, upload):
        users = self._collection("users")
        users.update_one.return_value.matched_count = 1
        avatar = SimpleUploadedFile(
            "avatar.png",
            b"\x89PNG\r\n\x1a\nmore",
            content_type="image/png",
        )

        response = self._request(
            "post",
            "/api/student/profile/avatar",
            {"avatar": avatar},
            format="multipart",
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["avatarUrl"], upload.return_value["secureUrl"])
        update = users.update_one.call_args.args[1]["$set"]
        self.assertEqual(update["avatarPublicId"], upload.return_value["publicId"])
        self.assertNotIn("file", update)
        upload.assert_called_once()

    def _install_in_memory_student_profiles(self, initial_profiles=None):
        documents = {
            item["studentId"]: dict(item)
            for item in (initial_profiles or [])
        }
        profiles = self._collection("student_profiles")

        def find_one(query):
            student_id = query.get("studentId")
            document = documents.get(student_id)
            return dict(document) if document is not None else None

        def update_one(query, update, **kwargs):
            student_id = query.get("studentId")
            document = documents.get(student_id)
            if document is None:
                if not kwargs.get("upsert"):
                    return SimpleNamespace(matched_count=0, modified_count=0)
                document = {"studentId": student_id, **dict(update.get("$setOnInsert", {}))}
                documents[student_id] = document
            document.update(update.get("$set", {}))
            return SimpleNamespace(matched_count=1, modified_count=1)

        profiles.find_one.side_effect = find_one
        profiles.update_one.side_effect = update_one
        profiles._documents = documents
        return profiles

    def test_completing_course_automatically_adds_skills_to_profile_and_persists_per_student(self):
        profiles = self._install_in_memory_student_profiles()
        other_student_id = str(ObjectId())
        course_id = ObjectId()
        lesson_id = ObjectId()
        course = {
            "_id": course_id,
            "title": "Python",
            "category": "Python",
            "skills": ["Python Programming", "Logical Thinking", "Problem Solving"],
            "modules": [{"lessons": [{"_id": lesson_id, "title": "Intro"}]}],
        }
        enrollment = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
            "status": "in-progress",
            "completedLessonIds": [],
            "startedLessonIds": [str(lesson_id)],
        }
        self._collection("courses").find_one.return_value = course
        self._collection("enrollments").find_one.return_value = enrollment
        self._collection("enrollments").find_one_and_update.side_effect = (
            lambda query, update, **kwargs: {**enrollment, **update.get("$set", {})}
        )
        self._collection("users").find_one.return_value = dict(self.user_document)

        with patch("student_api.views.send_course_completed_email"):
            complete_response = self._request(
                "patch",
                f"/api/enrollments/{enrollment['_id']}/progress",
                {
                    "lessonId": str(lesson_id),
                    "positionSeconds": 120,
                    "videoDurationSeconds": 120,
                    "completed": True,
                },
                format="json",
            )

        self.assertEqual(complete_response.status_code, 200)
        self.assertEqual(complete_response.json()["status"], "completed")

        profile_response = self._request("get", "/api/student/profile")
        self.assertEqual(profile_response.status_code, 200)
        saved_skills = profile_response.json()["profile"]["skills"]
        self.assertEqual(
            [item["name"] for item in saved_skills],
            ["Python Programming", "Logical Thinking", "Problem Solving"],
        )

        # Simulate page refresh and verify persistence plus strict isolation from other students.
        refreshed_response = self._request("get", "/api/student/profile")
        self.assertEqual(refreshed_response.status_code, 200)
        self.assertEqual(
            [item["name"] for item in refreshed_response.json()["profile"]["skills"]],
            ["Python Programming", "Logical Thinking", "Problem Solving"],
        )
        self.assertIsNone(profiles.find_one({"studentId": other_student_id}))

    def test_overlapping_course_skills_prevent_duplicates_and_preserve_existing_skills(self):
        profiles = self._install_in_memory_student_profiles([
            {
                "studentId": str(self.user_id),
                "skills": [
                    {"_id": "existing-git", "name": "Git", "category": "Tools & Technologies"},
                    {"_id": "course-skill:python programming", "name": "Python Programming", "category": "Python"},
                ],
            }
        ])
        course_id = ObjectId()
        lesson_id = ObjectId()
        course = {
            "_id": course_id,
            "title": "Full Stack Development",
            "category": "Full Stack Development",
            "skills": [
                "  python   programming ",
                "React Development",
                "Problem Solving",
                "Django Development",
                "Problem Solving",
            ],
            "modules": [{"lessons": [{"_id": lesson_id, "title": "Full Stack Capstone"}]}],
        }
        enrollment = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
            "status": "in-progress",
            "completedLessonIds": [str(lesson_id)],
        }
        self._collection("enrollments").update_one.return_value.matched_count = 1
        self._collection("users").find_one.return_value = dict(self.user_document)

        from student_api.views import _persist_course_progress

        with (
            patch("student_api.views.collection", side_effect=self._collection),
            patch("student_api.views.send_course_completed_email"),
        ):
            fields = _persist_course_progress(
                enrollment,
                {"status": "completed", "percentage": 100},
                student=SimpleNamespace(id=str(self.user_id), name="External Learner", email="learner@example.com"),
                course=course,
            )

        self.assertEqual(fields["status"], "completed")
        saved_skills = profiles._documents[str(self.user_id)]["skills"]
        self.assertEqual(
            [item["name"] for item in saved_skills],
            ["Git", "Python Programming", "React Development", "Problem Solving", "Django Development"],
        )
        self.assertEqual(saved_skills[0]["_id"], "existing-git")

    def test_repeated_completion_requests_do_not_duplicate_skills(self):
        profiles = self._install_in_memory_student_profiles()
        course_id = ObjectId()
        lesson_id = ObjectId()
        course = {
            "_id": course_id,
            "title": "Prompt Engineering",
            "category": "Prompt Engineering",
            "skills": ["Prompt Writing", "AI Communication"],
            "modules": [{"lessons": [{"_id": lesson_id, "title": "Lesson 1"}]}],
        }
        enrollment = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
            "status": "in-progress",
            "completedLessonIds": [],
        }
        self._collection("courses").find_one.return_value = course
        self._collection("enrollments").find_one.return_value = enrollment
        self._collection("enrollments").find_one_and_update.side_effect = (
            lambda query, update, **kwargs: {**enrollment, **update.get("$set", {})}
        )

        payload = {
            "lessonId": str(lesson_id),
            "positionSeconds": 60,
            "videoDurationSeconds": 60,
            "completed": True,
        }
        with patch("student_api.views.send_course_completed_email"):
            first = self._request("patch", f"/api/enrollments/{enrollment['_id']}/progress", payload, format="json")
            enrollment.update({
                "status": "completed",
                "completedLessonIds": [str(lesson_id)],
                "completedAt": datetime.now(timezone.utc),
            })
            second = self._request("patch", f"/api/enrollments/{enrollment['_id']}/progress", payload, format="json")

        self.assertEqual(first.status_code, 200)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(profiles.update_one.call_count, 1)
        self.assertEqual(
            [item["name"] for item in profiles._documents[str(self.user_id)]["skills"]],
            ["Prompt Writing", "AI Communication"],
        )

    def test_incomplete_courses_and_courses_without_skills_do_not_award_skills(self):
        profiles = self._install_in_memory_student_profiles()
        course_id = ObjectId()
        lesson_1 = ObjectId()
        lesson_2 = ObjectId()
        incomplete_course = {
            "_id": course_id,
            "title": "UI/UX Design",
            "category": "UI/UX Design",
            "skills": ["UI Design", "Figma"],
            "modules": [{
                "lessons": [
                    {"_id": lesson_1, "title": "Lesson 1"},
                    {"_id": lesson_2, "title": "Lesson 2"},
                ],
            }],
        }
        enrollment = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(course_id),
            "status": "in-progress",
            "completedLessonIds": [],
        }
        self._collection("courses").find_one.return_value = incomplete_course
        self._collection("enrollments").find_one.return_value = enrollment
        self._collection("enrollments").find_one_and_update.side_effect = (
            lambda query, update, **kwargs: {**enrollment, **update.get("$set", {})}
        )

        partial_response = self._request(
            "patch",
            f"/api/enrollments/{enrollment['_id']}/progress",
            {
                "lessonId": str(lesson_1),
                "positionSeconds": 60,
                "videoDurationSeconds": 60,
                "completed": True,
            },
            format="json",
        )
        self.assertEqual(partial_response.status_code, 200)
        self.assertEqual(partial_response.json()["status"], "in-progress")
        self.assertEqual(profiles.update_one.call_count, 0)

        no_skill_course = {
            "_id": ObjectId(),
            "title": "Orientation",
            "skills": [],
            "modules": [{"lessons": [{"_id": lesson_1, "title": "Welcome"}]}],
        }
        no_skill_enrollment = {
            "_id": ObjectId(),
            "studentId": str(self.user_id),
            "courseId": str(no_skill_course["_id"]),
            "status": "in-progress",
            "completedLessonIds": [str(lesson_1)],
        }
        self._collection("enrollments").update_one.return_value.matched_count = 1

        from student_api.views import _persist_course_progress

        with (
            patch("student_api.views.collection", side_effect=self._collection),
            patch("student_api.views.send_course_completed_email"),
        ):
            _persist_course_progress(
                no_skill_enrollment,
                {"status": "completed", "percentage": 100},
                student=SimpleNamespace(id=str(self.user_id), name="External Learner", email="learner@example.com"),
                course=no_skill_course,
            )

        self.assertEqual(profiles.update_one.call_count, 0)

    def test_manual_skill_mutation_is_rejected_while_profile_updates_preserve_earned_skills(self):
        profiles = self._install_in_memory_student_profiles([
            {
                "studentId": str(self.user_id),
                "skills": [
                    {"_id": "course-skill:python programming", "name": "Python Programming", "category": "Python"},
                ],
            }
        ])
        self._collection("users").find_one.return_value = dict(self.user_document)

        rejected = self._request(
            "patch",
            "/api/student/profile",
            {"skills": [{"name": "Manual Hack Skill"}]},
            format="json",
        )
        self.assertEqual(rejected.status_code, 400)
        self.assertEqual(
            [item["name"] for item in profiles._documents[str(self.user_id)]["skills"]],
            ["Python Programming"],
        )

        allowed = self._request(
            "patch",
            "/api/student/profile",
            {"headline": "Python Developer"},
            format="json",
        )
        self.assertEqual(allowed.status_code, 200)
        self.assertEqual(allowed.json()["profile"]["headline"], "Python Developer")
        self.assertEqual(
            [item["name"] for item in allowed.json()["profile"]["skills"]],
            ["Python Programming"],
        )

    def test_resume_download_extracts_skill_names_and_excludes_raw_metadata(self):
        self._install_in_memory_student_profiles([
            {
                "studentId": str(self.user_id),
                "headline": "Full Stack & AI Learner",
                "bio": "Building reliable web apps & Python tools <for production>.",
                "location": "Bengaluru, India",
                "phone": "+91 98765 43210",
                "skills": [
                    {
                        "_id": "course-skill:python programming",
                        "name": "Python Programming",
                        "category": "Python",
                        "source": "course_completion",
                        "courseId": "course-1",
                        "earnedAt": datetime(2026, 12, 10, tzinfo=timezone.utc),
                    },
                    {
                        "_id": "course-skill:react development",
                        "name": "React Development",
                        "category": "Full Stack Development",
                        "source": "course_completion",
                    },
                    {
                        "_id": "dup-skill",
                        "name": "python   programming",
                        "category": "Full Stack Development",
                    },
                    {"_id": "broken-skill", "name": "[object Object]"},
                ],
                "socialLinks": {
                    "linkedin": "https://linkedin.com/in/external-learner",
                    "github": "https://github.com/external-learner",
                },
                "education": [
                    {
                        "institution": "National Institute of Technology",
                        "degree": "B.Tech",
                        "fieldOfStudy": "Computer Science",
                        "startYear": "2022",
                        "endYear": "2026",
                        "academicDetails": "GPA: 8.9/10",
                    }
                ],
                "projects": [
                    {
                        "title": "LMS Analytics Dashboard",
                        "role": "Lead Developer",
                        "completionDate": "Nov 2026",
                        "technologies": ["React", "Django", "MongoDB"],
                        "githubUrl": "https://github.com/external-learner/lms-analytics",
                        "description": "Built cohort tracking & real-time exports.",
                    }
                ],
                "experience": [
                    {
                        "organization": "Acme Tech",
                        "position": "Software Intern",
                        "employmentType": "Internship",
                        "startDate": "May 2026",
                        "endDate": "Aug 2026",
                        "description": "Developed REST endpoints\nAutomated test pipelines",
                    }
                ],
                "externalCertifications": [
                    {
                        "name": "AWS Cloud Practitioner",
                        "issuingOrganization": "Amazon Web Services",
                        "issueDate": "Oct 2026",
                        "credentialUrl": "https://credly.com/badges/123",
                    }
                ],
            }
        ])
        self._collection("users").find_one.return_value = {
            **self.user_document,
            "fullName": "Asha Nair",
        }
        completed_course_id = ObjectId()
        in_progress_course_id = ObjectId()
        self._collection("courses").find_one.side_effect = lambda query: (
            {"_id": completed_course_id, "title": "Python"}
            if str(completed_course_id) in {str(query.get("_id")), *(map(str, query.get("_id", {}).get("$in", [])) if isinstance(query.get("_id"), dict) else [])}
            else {"_id": in_progress_course_id, "title": "Incomplete Course"}
        )
        self._collection("enrollments").find.return_value.sort.return_value.limit.return_value = [
            {
                "_id": ObjectId(),
                "studentId": str(self.user_id),
                "courseId": str(completed_course_id),
                "status": "completed",
                "completedAt": datetime(2026, 12, 10, tzinfo=timezone.utc),
            },
            {
                "_id": ObjectId(),
                "studentId": str(self.user_id),
                "courseId": str(in_progress_course_id),
                "status": "in-progress",
            },
        ]
        self._collection("certificates").find.return_value.sort.return_value.limit.return_value = [
            {
                "_id": "course-completion-1",
                "certificateId": "AH-VERIFY1234",
                "courseId": str(completed_course_id),
                "courseName": "Python",
                "issuedAt": datetime(2026, 12, 10, tzinfo=timezone.utc),
            }
        ]

        rendered_paragraphs = []
        from student_api import resume_generation

        orig_paragraph = resume_generation.Paragraph

        def capture_paragraph(text, *args, **kwargs):
            rendered_paragraphs.append(str(text))
            return orig_paragraph(text, *args, **kwargs)

        with patch.object(resume_generation, "Paragraph", side_effect=capture_paragraph):
            response = self._request("get", "/api/student/profile/resume")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Content-Type"], "application/pdf")
        self.assertEqual(
            response["Content-Disposition"],
            'attachment; filename="Asha_Nair_Resume.pdf"',
        )
        self.assertTrue(response.content.startswith(b"%PDF-1."))
        self.assertTrue(response.content.rstrip().endswith(b"%%EOF"))

        joined = "\n".join(rendered_paragraphs)
        for expected in (
            "Asha Nair",
            "learner@example.com",
            "+91 98765 43210",
            "Bengaluru, India",
            "linkedin.com/in/external-learner",
            "github.com/external-learner",
            "Python Programming",
            "React Development",
            "National Institute of Technology",
            "LMS Analytics Dashboard",
            "Software Intern",
            "AH-VERIFY1234",
            "AWS Cloud Practitioner",
        ):
            self.assertIn(expected, joined)

        self.assertEqual(joined.count("Python Programming"), 1)
        self.assertNotIn("Incomplete Course", joined)
        for forbidden in ("course_completion", "course-skill:", "earnedAt", "[object Object]", "'_id'"):
            self.assertNotIn(forbidden, joined)

    def test_resume_download_with_minimal_profile_omits_empty_sections(self):
        self._install_in_memory_student_profiles([
            {"studentId": str(self.user_id), "skills": []}
        ])
        self._collection("users").find_one.return_value = {
            "_id": self.user_id,
            "email": "minimal@example.com",
            "fullName": "Sam Minimal",
            "role": "student",
        }
        self._collection("enrollments").find.return_value.sort.return_value.limit.return_value = []
        self._collection("certificates").find.return_value.sort.return_value.limit.return_value = []

        rendered_paragraphs = []
        from student_api import resume_generation

        orig_paragraph = resume_generation.Paragraph

        def capture_paragraph(text, *args, **kwargs):
            rendered_paragraphs.append(str(text))
            return orig_paragraph(text, *args, **kwargs)

        with patch.object(resume_generation, "Paragraph", side_effect=capture_paragraph):
            response = self._request("get", "/api/student/profile/resume")

        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.content.startswith(b"%PDF-1."))
        joined = "\n".join(rendered_paragraphs)
        self.assertIn("Sam Minimal", joined)
        self.assertIn("minimal@example.com", joined)
        for omitted_heading in (
            "PROFESSIONAL SUMMARY",
            "SKILLS",
            "EXPERIENCE",
            "PROJECTS",
            "EDUCATION",
            "COURSES &amp; CERTIFICATIONS",
        ):
            self.assertNotIn(omitted_heading, joined)

    def test_resume_pdf_renders_page_numbers_across_multiple_pages(self):
        import re as _re
        from student_api.resume_generation import (
            _ResumeNumberedCanvas,
            build_resume_context,
            generate_resume_pdf,
        )

        context = build_resume_context(
            {"fullName": "Jordan Lee", "email": "jordan@example.com"},
            {
                "bio": "Dedicated engineer with broad technical training.",
                "skills": [{"name": f"Technical Skill {i}"} for i in range(1, 175)],
            },
        )
        self.assertEqual(len(context["skills"]), 174)

        footer_labels = []
        with patch.object(
            _ResumeNumberedCanvas,
            "drawRightString",
            side_effect=lambda *args: footer_labels.append(args[3]),
            autospec=True,
        ):
            pdf_bytes = generate_resume_pdf(context)

        self.assertTrue(pdf_bytes.startswith(b"%PDF-1."))
        page_counts = [int(count) for count in _re.findall(rb"/Count (\d+)", pdf_bytes)]
        self.assertTrue(any(count >= 2 for count in page_counts))
        self.assertEqual(len(footer_labels), max(page_counts))
        self.assertEqual(footer_labels[0], f"Page 1 of {max(page_counts)}")
        self.assertEqual(footer_labels[-1], f"Page {max(page_counts)} of {max(page_counts)}")

    def test_resume_endpoint_requires_authentication(self):
        unauthenticated = APIClient()
        response = unauthenticated.get("/api/student/profile/resume")
        self.assertEqual(response.status_code, 401)


class MockInterviewQuestionGenerationTests(SimpleTestCase):
    def setUp(self):
        self.client = APIClient()
        self.user_id = ObjectId()
        self.other_user_id = ObjectId()
        self.user_document = {
            "_id": self.user_id,
            "email": "student@example.com",
            "name": "Interview Student",
            "role": "student",
            "accountType": "hustler",
            "status": "approved",
            "approvalStatus": "approved",
            "is_active": True,
        }
        token = jwt.encode(
            {"sub": str(self.user_id), "role": "student", "type": "access"},
            settings.SECRET_KEY,
            algorithm="HS256",
        )
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {token}")
        self.sessions_store = {}

    def _collections(self, name):
        sessions_store = self.sessions_store
        user_doc = self.user_document

        class FakeUsers:
            def find_one(self, query):
                if str(query.get("_id")) == str(user_doc["_id"]):
                    return dict(user_doc)
                return None

        class FakeSessions:
            def insert_one(self, document):
                stored = dict(document)
                sessions_store[stored["_id"]] = stored
                return SimpleNamespace(inserted_id=stored["_id"])

            def find_one(self, query):
                doc = sessions_store.get(query.get("_id"))
                if doc is None:
                    return None
                if "studentId" in query and doc.get("studentId") != query["studentId"]:
                    return None
                return dict(doc)

            def update_one(self, query, update):
                doc = sessions_store.get(query.get("_id"))
                if doc is None:
                    return SimpleNamespace(matched_count=0, modified_count=0)
                if "studentId" in query and doc.get("studentId") != query["studentId"]:
                    return SimpleNamespace(matched_count=0, modified_count=0)
                status_filter = query.get("status")
                if isinstance(status_filter, dict) and "$ne" in status_filter:
                    if doc.get("status") == status_filter["$ne"]:
                        return SimpleNamespace(matched_count=0, modified_count=0)
                elif status_filter is not None and doc.get("status") != status_filter:
                    return SimpleNamespace(matched_count=0, modified_count=0)
                updates = update.get("$set", {}) if isinstance(update, dict) else {}
                updated_doc = {**doc, **updates}
                for path, value in updates.items():
                    if "." not in path:
                        continue
                    parts = path.split(".")
                    target = updated_doc
                    for part in parts[:-1]:
                        target = target.setdefault(part, {})
                    target[parts[-1]] = value
                    updated_doc.pop(path, None)
                sessions_store[doc["_id"]] = updated_doc
                return SimpleNamespace(matched_count=1, modified_count=1)

            def find(self, query):
                matches = [
                    dict(doc)
                    for doc in sessions_store.values()
                    if doc.get("studentId") == query.get("studentId")
                ]

                class FakeCursor(list):
                    def sort(self, key, direction):
                        super().sort(key=lambda item: item.get(key), reverse=direction < 0)
                        return self

                    def limit(self, count):
                        return FakeCursor(self[:count])

                return FakeCursor(matches)

        if name == "users":
            return FakeUsers()
        if name == "mock_interview_sessions":
            return FakeSessions()
        return MagicMock()

    def _request(self, method, path, *args, **kwargs):
        with (
            patch("authentication.jwt.collection", side_effect=self._collections),
            patch("student_api.mock_interview_views.collection", side_effect=self._collections),
        ):
            return getattr(self.client, method)(path, *args, **kwargs)

    @staticmethod
    def _mock_gemini_payload(count, *, interview_type="mixed", difficulty="intermediate", language="en"):
        import json as _json

        items = []
        for idx in range(count):
            category = (
                "technical"
                if interview_type == "technical"
                else "behavioral"
                if interview_type == "behavioral"
                else ("technical" if idx % 2 == 0 else "behavioral")
            )
            question_text = (
                f"Question d'entretien {idx + 1} sur les API"
                if language == "fr"
                else f"Sample interview question {idx + 1} on system design"
            )
            focus = "Architecture API" if language == "fr" else "API Architecture"
            follow_up = "Pouvez-vous préciser votre approche ?" if language == "fr" else "Can you walk through an edge case?"
            items.append({
                "question": question_text,
                "category": category,
                "difficulty": difficulty,
                "focusArea": focus,
                "followUpPrompt": follow_up,
            })
        return _json.dumps({"questions": items})

    def test_unauthenticated_and_unconfigured_requests_fail_cleanly(self):
        anon = APIClient()
        unauth = anon.post(
            "/api/mock-interviews/generate-questions",
            {
                "jobRole": "Backend Developer",
                "experience": "entry",
                "interviewType": "technical",
                "difficulty": "beginner",
                "language": "en",
                "duration": "10",
            },
            format="json",
        )
        self.assertEqual(unauth.status_code, 401)

        from django.test import override_settings

        with override_settings(GEMINI_API_KEY=""):
            missing_key = self._request(
                "post",
                "/api/mock-interviews/generate-questions",
                {
                    "jobRole": "Backend Developer",
                    "experience": "entry",
                    "interviewType": "technical",
                    "difficulty": "beginner",
                    "language": "en",
                    "duration": "10",
                },
                format="json",
            )
        self.assertEqual(missing_key.status_code, 503)
        self.assertIn("GEMINI_API_KEY", missing_key.json()["message"])

    def test_duration_derives_exact_question_counts_and_persists_owned_session(self):
        from django.test import override_settings

        expected_counts = {"2": 2, "5": 4, "10": 6, "15": 10, "20": 13}
        for duration, count in expected_counts.items():
            gemini_client = MagicMock()
            gemini_client.models.generate_content.return_value = SimpleNamespace(
                text=self._mock_gemini_payload(count, interview_type="mixed", difficulty="intermediate"),
            )
            with (
                override_settings(GEMINI_API_KEY="test-key", GEMINI_MODEL="gemini-3.5-flash-lite"),
                patch("student_api.mock_interview_views.genai.Client", return_value=gemini_client),
            ):
                response = self._request(
                    "post",
                    "/api/mock-interviews/generate-questions",
                    {
                        "jobRole": "Full Stack Developer",
                        "experience": "mid",
                        "interviewType": "mixed",
                        "difficulty": "intermediate",
                        "language": "en",
                        "duration": duration,
                        "answerMode": "text",
                    },
                    format="json",
                )
            self.assertEqual(response.status_code, 201)
            body = response.json()
            self.assertEqual(body["questionCount"], count)
            self.assertEqual(len(body["questions"]), count)
            self.assertIn("Full Stack Developer", gemini_client.models.generate_content.call_args.kwargs["contents"])

            session_res = self._request("get", f"/api/mock-interviews/sessions/{body['sessionId']}")
            self.assertEqual(session_res.status_code, 200)
            self.assertEqual(len(session_res.json()["questions"]), count)
            if duration in {"5", "10"}:
                start_path = f"/api/mock-interviews/sessions/{body['sessionId']}/start"
                started = self._request("post", start_path, {}, format="json")
                self.assertEqual(started.status_code, 200)
                started_at = datetime.fromisoformat(started.json()["startedAt"])
                expires_at = datetime.fromisoformat(started.json()["expiresAt"])
                self.assertEqual((expires_at - started_at).total_seconds(), int(duration) * 60)
                resumed = self._request("post", start_path, {}, format="json")
                self.assertEqual(resumed.json()["startedAt"], started.json()["startedAt"])
                self.assertEqual(resumed.json()["expiresAt"], started.json()["expiresAt"])

            other_token = jwt.encode(
                {"sub": str(self.other_user_id), "role": "student", "type": "access"},
                settings.SECRET_KEY,
                algorithm="HS256",
            )
            other_client = APIClient()
            other_client.credentials(HTTP_AUTHORIZATION=f"Bearer {other_token}")
            other_user = {**self.user_document, "_id": self.other_user_id}
            with (
                patch("authentication.jwt.collection", return_value=SimpleNamespace(find_one=lambda q: other_user)),
                patch("student_api.mock_interview_views.collection", side_effect=self._collections),
            ):
                forbidden_res = other_client.get(f"/api/mock-interviews/sessions/{body['sessionId']}")
            self.assertEqual(forbidden_res.status_code, 404)

    def test_french_generation_fallback_model_and_error_handling(self):
        from django.test import override_settings

        gemini_client = MagicMock()
        server_error = RuntimeError("overloaded")
        server_error.code = 503
        gemini_client.models.generate_content.side_effect = [
            server_error,
            server_error,
            SimpleNamespace(
                text=self._mock_gemini_payload(
                    10,
                    interview_type="behavioral",
                    difficulty="advanced",
                    language="fr",
                ),
            ),
        ]

        with (
            override_settings(
                GEMINI_API_KEY="test-key",
                GEMINI_MODEL="gemini-3.5-flash-lite",
                GEMINI_FALLBACK_MODEL="gemini-3.8-flash",
            ),
            patch("student_api.mock_interview_views.genai.Client", return_value=gemini_client),
            patch("student_api.mock_interview_views.time.sleep"),
        ):
            response = self._request(
                "post",
                "/api/mock-interviews/generate-questions",
                {
                    "jobRole": "Product Manager",
                    "experience": "mid",
                    "interviewType": "behavioral",
                    "difficulty": "advanced",
                    "language": "fr",
                    "duration": "15",
                },
                format="json",
            )

        self.assertEqual(response.status_code, 201)
        body = response.json()
        self.assertEqual(body["language"], "fr")
        self.assertEqual(len(body["questions"]), 10)
        self.assertEqual(body["questions"][0]["category"], "behavioral")
        prompt_sent = gemini_client.models.generate_content.call_args.kwargs["contents"]
        self.assertIn("French", prompt_sent)
        self.assertEqual(gemini_client.models.generate_content.call_args.kwargs["model"], "gemini-3.8-flash")

        # Invalid JSON from Gemini does not save a broken session.
        bad_client = MagicMock()
        bad_client.models.generate_content.return_value = SimpleNamespace(text="{not valid json")
        before_count = len(self.sessions_store)
        with (
            override_settings(GEMINI_API_KEY="test-key"),
            patch("student_api.mock_interview_views.genai.Client", return_value=bad_client),
        ):
            bad_res = self._request(
                "post",
                "/api/mock-interviews/generate-questions",
                {
                    "jobRole": "Data Analyst",
                    "experience": "fresher",
                    "interviewType": "technical",
                    "difficulty": "beginner",
                    "language": "en",
                    "duration": "10",
                },
                format="json",
            )
        self.assertEqual(bad_res.status_code, 502)
        self.assertEqual(len(self.sessions_store), before_count)

    def test_duration_overrides_manual_question_count_and_allows_omitted_duration(self):
        from django.test import override_settings

        enforced_client = MagicMock()
        enforced_client.models.generate_content.return_value = SimpleNamespace(
            text=self._mock_gemini_payload(6, interview_type="technical", difficulty="intermediate", language="en")
        )
        with (
            override_settings(GEMINI_API_KEY="test-key", GEMINI_MODEL="gemini-3.5-flash-lite"),
            patch("student_api.mock_interview_views.genai.Client", return_value=enforced_client),
        ):
            res = self._request(
                "post",
                "/api/mock-interviews/generate-questions",
                {
                    "jobRole": "Backend Developer",
                    "experience": "mid",
                    "interviewType": "technical",
                    "difficulty": "intermediate",
                    "language": "en",
                    "duration": "10",
                    "questionCount": 20,
                },
                format="json",
            )
        self.assertEqual(res.status_code, 201)
        self.assertEqual(res.json()["questionCount"], 6)
        self.assertEqual(len(res.json()["questions"]), 6)

        explicit_client = MagicMock()
        explicit_client.models.generate_content.return_value = SimpleNamespace(
            text=self._mock_gemini_payload(4, interview_type="behavioral", difficulty="intermediate", language="en")
        )
        with (
            override_settings(GEMINI_API_KEY="test-key", GEMINI_MODEL="gemini-3.5-flash-lite"),
            patch("student_api.mock_interview_views.genai.Client", return_value=explicit_client),
        ):
            explicit_res = self._request(
                "post",
                "/api/mock-interviews/generate-questions",
                {
                    "jobRole": "Backend Developer",
                    "experience": "mid",
                    "interviewType": "behavioral",
                    "difficulty": "intermediate",
                    "language": "en",
                    "questionCount": 4,
                },
                format="json",
            )
        self.assertEqual(explicit_res.status_code, 201)
        self.assertEqual(explicit_res.json()["questionCount"], 4)
        self.assertEqual(len(explicit_res.json()["questions"]), 4)

    @staticmethod
    def _mock_evaluation_payload(question_ids, *, overall_score=84, language="en"):
        import json as _json

        is_fr = language == "fr"
        return _json.dumps({
            "overallScore": overall_score,
            "overallFeedback": (
                "Excellente maîtrise technique avec des exemples précis."
                if is_fr
                else "Strong overall performance with clear architectural reasoning."
            ),
            "strengths": [
                "Explication structurée" if is_fr else "Clear structured communication",
                "Bonne compréhension des API" if is_fr else "Solid API design tradeoffs",
            ],
            "areasForImprovement": [
                "Détailler la gestion d'erreurs" if is_fr else "Add deeper failure-mode metrics",
            ],
            "recommendations": [
                "Quantifier les résultats obtenus" if is_fr else "Use measurable production metrics in examples",
            ],
            "questionEvaluations": [
                {
                    "questionId": qid,
                    "score": max(0, min(100, overall_score - (idx * 3))),
                    "qualityAndRelevance": (
                        "Réponse pertinente et bien structurée."
                        if is_fr
                        else "Relevant, focused, and clearly structured answer."
                    ),
                    "technicalAccuracy": (
                        "Concepts techniques exacts."
                        if is_fr
                        else "Technically accurate explanation with solid fundamentals."
                    ),
                    "detailedFeedback": (
                        f"Bonne réponse pour {qid}, pensez à préciser les cas limites."
                        if is_fr
                        else f"Strong response for {qid}; expand on edge-case mitigation."
                    ),
                    "whatWasGood": [
                        "Exemple concret" if is_fr else "Concrete real-world example",
                    ],
                    "whatCouldBeImproved": [
                        "Mentionner la observabilité" if is_fr else "Cover monitoring and rollback criteria",
                    ],
                    "suggestedBetterAnswer": (
                        "Commencez par le contexte, puis détaillez la solution et l'impact mesuré."
                        if is_fr
                        else "Frame the constraint first, explain the architecture decision, and close with measured outcomes."
                    ),
                }
                for idx, qid in enumerate(question_ids)
            ],
        })

    def _create_sample_session(self, count=2, language="en"):
        from django.test import override_settings

        gen_client = MagicMock()
        gen_client.models.generate_content.return_value = SimpleNamespace(
            text=self._mock_gemini_payload(count, interview_type="mixed", difficulty="intermediate", language=language)
        )
        with (
            override_settings(GEMINI_API_KEY="test-key", GEMINI_MODEL="gemini-3.5-flash-lite"),
            patch("student_api.mock_interview_views.genai.Client", return_value=gen_client),
        ):
            res = self._request(
                "post",
                "/api/mock-interviews/generate-questions",
                {
                    "jobRole": "Backend Developer",
                    "experience": "mid",
                    "interviewType": "mixed",
                    "difficulty": "intermediate",
                    "language": language,
                    "duration": "2",
                    "questionCount": count,
                },
                format="json",
            )
        self.assertEqual(res.status_code, 201)
        session = res.json()
        start_res = self._request(
            "post",
            f"/api/mock-interviews/sessions/{session['sessionId']}/start",
            {},
            format="json",
        )
        self.assertEqual(start_res.status_code, 200)
        started_session = start_res.json()
        self.sessions_store[ObjectId(started_session["sessionId"])]["recordings"] = [
            {"publicId": "test/mock-interview-recording", "segmentIndex": 0, "duration": 1.0}
        ]
        return started_session

    def test_submit_evaluates_saves_results_and_prevents_duplicates(self):
        from django.test import override_settings

        session = self._create_sample_session(count=2, language="en")
        session_id = session["sessionId"]
        question_ids = [q["id"] for q in session["questions"]]

        # Unauthenticated requests are rejected.
        anon = APIClient()
        self.assertEqual(
            anon.post(
                f"/api/mock-interviews/sessions/{session_id}/submit",
                {"answers": {"q-1": "Answer"}},
                format="json",
            ).status_code,
            401,
        )
        self.assertEqual(
            anon.get(f"/api/mock-interviews/sessions/{session_id}/results").status_code,
            401,
        )

        # Results are not ready before submission.
        pending_res = self._request("get", f"/api/mock-interviews/sessions/{session_id}/results")
        self.assertEqual(pending_res.status_code, 409)

        # Another student cannot submit or read results for someone else's session.
        other_token = jwt.encode(
            {"sub": str(self.other_user_id), "role": "student", "type": "access"},
            settings.SECRET_KEY,
            algorithm="HS256",
        )
        other_client = APIClient()
        other_client.credentials(HTTP_AUTHORIZATION=f"Bearer {other_token}")
        other_user = {**self.user_document, "_id": self.other_user_id}
        with (
            patch("authentication.jwt.collection", return_value=SimpleNamespace(find_one=lambda q: other_user)),
            patch("student_api.mock_interview_views.collection", side_effect=self._collections),
        ):
            self.assertEqual(
                other_client.post(
                    f"/api/mock-interviews/sessions/{session_id}/submit",
                    {"answers": {"q-1": "Trying another user's session"}},
                    format="json",
                ).status_code,
                404,
            )
            self.assertEqual(
                other_client.get(f"/api/mock-interviews/sessions/{session_id}/results").status_code,
                404,
            )

        # Valid submission triggers Gemini evaluation, saves in MongoDB, and returns results.
        eval_client = MagicMock()
        eval_client.models.generate_content.return_value = SimpleNamespace(
            text=self._mock_evaluation_payload(question_ids, overall_score=86, language="en")
        )
        submitted_answers = {
            "q-1": "I design stateless REST services with idempotency keys and connection pooling.",
            "q-2": "During an outage I coordinated rollback, added circuit breakers, and wrote a postmortem.",
        }
        with (
            override_settings(GEMINI_API_KEY="test-key", GEMINI_MODEL="gemini-3.5-flash-lite"),
            patch("student_api.mock_interview_views.genai.Client", return_value=eval_client),
        ):
            submit_res = self._request(
                "post",
                f"/api/mock-interviews/sessions/{session_id}/submit",
                {"answers": submitted_answers},
                format="json",
            )

        self.assertEqual(submit_res.status_code, 200)
        body = submit_res.json()
        self.assertEqual(body["status"], "completed")
        self.assertEqual(body["overallScore"], 86)
        self.assertEqual(len(body["questionEvaluations"]), 2)
        self.assertEqual(body["questionEvaluations"][0]["submittedAnswer"], submitted_answers["q-1"])
        self.assertEqual(body["questionEvaluations"][1]["submittedAnswer"], submitted_answers["q-2"])
        self.assertTrue(body["completedAt"])

        # Saved results can be retrieved repeatedly via GET .../results.
        fetched_res = self._request("get", f"/api/mock-interviews/sessions/{session_id}/results")
        self.assertEqual(fetched_res.status_code, 200)
        self.assertEqual(fetched_res.json()["overallScore"], 86)
        self.assertEqual(len(fetched_res.json()["questionEvaluations"]), 2)

        # Duplicate submission is rejected without calling Gemini again.
        with (
            override_settings(GEMINI_API_KEY="test-key"),
            patch("student_api.mock_interview_views.genai.Client") as duplicate_client_cls,
        ):
            dup_res = self._request(
                "post",
                f"/api/mock-interviews/sessions/{session_id}/submit",
                {"answers": submitted_answers},
                format="json",
            )
        self.assertEqual(dup_res.status_code, 409)
        self.assertTrue(dup_res.json()["alreadyCompleted"])
        duplicate_client_cls.assert_not_called()

    def test_expired_session_rejects_drafts_and_evaluates_saved_final_answers(self):
        from django.test import override_settings

        session = self._create_sample_session(count=2, language="en")
        session_id = session["sessionId"]
        session_doc = self.sessions_store[ObjectId(session_id)]
        session_doc["draftAnswers"] = {"q-1": "Answer saved before the deadline"}
        session_doc["expiresAt"] = datetime.now(timezone.utc) - timedelta(seconds=1)
        expected_expiry = session_doc["expiresAt"].isoformat()
        question_ids = [question["id"] for question in session["questions"]]
        start_again = self._request(
            "post",
            f"/api/mock-interviews/sessions/{session_id}/start",
            {},
            format="json",
        )
        self.assertEqual(start_again.status_code, 200)
        self.assertEqual(start_again.json()["expiresAt"], expected_expiry)
        self.assertTrue(start_again.json()["isExpired"])

        rejected = self._request(
            "post",
            f"/api/mock-interviews/sessions/{session_id}/answers",
            {"questionId": question_ids[0], "answer": "too late"},
            format="json",
        )
        self.assertEqual(rejected.status_code, 410)
        self.assertTrue(rejected.json()["expired"])

        details = self._request("get", f"/api/mock-interviews/sessions/{session_id}")
        self.assertEqual(details.json()["status"], "expired")
        self.assertTrue(details.json()["isExpired"])

        eval_client = MagicMock()
        eval_client.models.generate_content.return_value = SimpleNamespace(
            text=self._mock_evaluation_payload(question_ids, overall_score=0, language="en")
        )
        with (
            override_settings(GEMINI_API_KEY="test-key", GEMINI_MODEL="gemini-3.5-flash-lite"),
            patch("student_api.mock_interview_views.genai.Client", return_value=eval_client),
        ):
            result = self._request(
                "post",
                f"/api/mock-interviews/sessions/{session_id}/submit",
                {
                    "answers": {
                        "q-1": "An answer submitted after the deadline",
                        "q-2": "",
                    }
                },
                format="json",
            )
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.json()["status"], "completed")
        self.assertEqual(
            result.json()["questionEvaluations"][0]["submittedAnswer"],
            "Answer saved before the deadline",
        )
        self.assertEqual(eval_client.models.generate_content.call_count, 1)

    def test_recording_upload_is_verified_and_attached_to_the_owned_session(self):
        session = self._create_sample_session(count=2, language="en")
        session_id = session["sessionId"]
        session_doc = self.sessions_store[ObjectId(session_id)]
        session_doc["startedAt"] = datetime.now(timezone.utc) - timedelta(seconds=10)
        session_doc["expiresAt"] = session_doc["startedAt"] + timedelta(minutes=2)
        public_id = "aihustle-lms/mock_interview_recording/student/session/segment-1"
        signed_upload = {
            "cloudName": "configured-cloud",
            "apiKey": "public-api-key",
            "timestamp": 123,
            "publicId": public_id,
            "overwrite": "false",
            "type": "authenticated",
            "resourceType": "video",
            "signature": "signed-parameters",
        }
        with patch(
            "student_api.mock_interview_views.create_signed_mock_interview_recording_upload",
            return_value=signed_upload,
        ) as create_signature:
            signature_response = self._request(
                "post",
                f"/api/mock-interviews/sessions/{session_id}/recording/signature",
                {"segmentIndex": 1},
                format="json",
            )
        self.assertEqual(signature_response.status_code, 200)
        self.assertEqual(signature_response.json()["type"], "authenticated")
        create_signature.assert_called_once_with(str(self.user_id), session_id, public_id=None)

        with patch(
            "student_api.mock_interview_views.get_media_metadata",
            return_value={
                "format": "webm",
                "bytes": 1_000_000,
                "duration": 2.0,
            },
        ) as inspect_media:
            complete_response = self._request(
                "post",
                f"/api/mock-interviews/sessions/{session_id}/recording/complete",
                {
                    "publicId": public_id,
                    "segmentIndex": 1,
                    "mimeType": "video/webm;codecs=vp8,opus",
                    "bytes": 1_000_000,
                    "durationMs": 2000,
                },
                format="json",
            )
        self.assertEqual(complete_response.status_code, 200)
        inspect_media.assert_called_once_with(public_id, "video", delivery_type="authenticated")
        self.assertEqual(len(session_doc["recordings"]), 2)

        repeated = self._request(
            "post",
            f"/api/mock-interviews/sessions/{session_id}/recording/complete",
            {
                "publicId": public_id,
                "segmentIndex": 1,
                "mimeType": "video/webm;codecs=vp8,opus",
                "bytes": 1_000_000,
                "durationMs": 2000,
            },
            format="json",
        )
        self.assertEqual(repeated.status_code, 200)
        self.assertEqual(repeated.json(), {"saved": True})
        self.assertEqual(len(session_doc["recordings"]), 2)

    def test_recording_upload_retries_until_cloudinary_metadata_is_available(self):
        session = self._create_sample_session(count=2, language="en")
        session_id = session["sessionId"]
        session_doc = self.sessions_store[ObjectId(session_id)]
        session_doc["startedAt"] = datetime.now(timezone.utc) - timedelta(seconds=10)
        public_id = "aihustle-lms/mock_interview_recording/student/session/metadata-retry"
        session_doc["pendingRecording"] = {"publicId": public_id, "segmentIndex": 1}
        metadata = {
            "format": "webm",
            "bytes": 1_000_000,
            "duration": 2.0,
        }

        with (
            patch(
                "student_api.mock_interview_views.get_media_metadata",
                side_effect=[
                    {**metadata, "duration": None},
                    metadata,
                ],
            ) as inspect_media,
            patch("student_api.mock_interview_views.time.sleep") as wait,
        ):
            response = self._request(
                "post",
                f"/api/mock-interviews/sessions/{session_id}/recording/complete",
                {
                    "publicId": public_id,
                    "segmentIndex": 1,
                    "mimeType": "video/webm;codecs=vp8,opus",
                    "bytes": 1_000_000,
                    "durationMs": 2000,
                },
                format="json",
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(inspect_media.call_count, 2)
        wait.assert_called_once_with(0.25)
        self.assertEqual(self.sessions_store[ObjectId(session_id)]["recordings"][-1]["duration"], 2.0)

    def test_recording_upload_uses_cloudinary_duration_for_legacy_retry(self):
        session = self._create_sample_session(count=2, language="en")
        session_id = session["sessionId"]
        session_doc = self.sessions_store[ObjectId(session_id)]
        session_doc["startedAt"] = datetime.now(timezone.utc) - timedelta(seconds=10)
        public_id = "aihustle-lms/mock_interview_recording/student/session/legacy-retry"
        session_doc["pendingRecording"] = {"publicId": public_id, "segmentIndex": 1}

        with patch(
            "student_api.mock_interview_views.get_media_metadata",
            return_value={"format": "webm", "bytes": 1_000_000, "duration": 2.0},
        ):
            response = self._request(
                "post",
                f"/api/mock-interviews/sessions/{session_id}/recording/complete",
                {
                    "publicId": public_id,
                    "segmentIndex": 1,
                    "mimeType": "video/webm;codecs=vp8,opus",
                    "bytes": 1_000_000,
                },
                format="json",
            )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(session_doc["recordings"][-1]["duration"], 2.0)

    def test_recording_upload_accepts_10_30_and_60_second_durations_in_milliseconds(self):
        session = self._create_sample_session(count=2, language="en")
        session_id = session["sessionId"]
        session_doc = self.sessions_store[ObjectId(session_id)]
        session_doc["startedAt"] = datetime.now(timezone.utc) - timedelta(seconds=110)
        durations = ((10_000, 10.25), (30_000, "30.75"), (60_000, 60.5))

        with patch(
            "student_api.mock_interview_views.get_media_metadata",
            side_effect=[
                {"format": "webm", "bytes": 1_000_000, "duration": actual_seconds}
                for _, actual_seconds in durations
            ],
        ):
            for segment_index, (duration_ms, _) in enumerate(durations, start=1):
                public_id = (
                    "aihustle-lms/mock_interview_recording/student/session/"
                    f"duration-{segment_index}"
                )
                self.sessions_store[ObjectId(session_id)]["pendingRecording"] = {
                    "publicId": public_id,
                    "segmentIndex": segment_index,
                }
                response = self._request(
                    "post",
                    f"/api/mock-interviews/sessions/{session_id}/recording/complete",
                    {
                        "publicId": public_id,
                        "segmentIndex": segment_index,
                        "mimeType": "video/webm;codecs=vp8,opus",
                        "bytes": 1_000_000,
                        "durationMs": duration_ms,
                    },
                    format="json",
                )
                self.assertEqual(response.status_code, 200, response.json())

        self.assertEqual(
            [recording["duration"] for recording in session_doc["recordings"][-3:]],
            [10.25, 30.75, 60.5],
        )

    def test_missing_cloudinary_duration_logs_raw_value_and_rejection_condition(self):
        session = self._create_sample_session(count=2, language="en")
        session_id = session["sessionId"]
        session_doc = self.sessions_store[ObjectId(session_id)]
        public_id = "aihustle-lms/mock_interview_recording/student/session/missing-duration"
        session_doc["pendingRecording"] = {"publicId": public_id, "segmentIndex": 1}

        with (
            self.assertLogs("student_api.mock_interview_views", level="WARNING") as captured,
            patch(
                "student_api.mock_interview_views.get_media_metadata",
                return_value={"format": "webm", "bytes": 1_000_000, "duration": None},
            ),
            patch("student_api.mock_interview_views.time.sleep"),
        ):
            response = self._request(
                "post",
                f"/api/mock-interviews/sessions/{session_id}/recording/complete",
                {
                    "publicId": public_id,
                    "segmentIndex": 1,
                    "mimeType": "video/webm;codecs=vp8,opus",
                    "bytes": 1_000_000,
                    "durationMs": 10_000,
                },
                format="json",
            )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["invalidFields"], ["duration"])
        logs = "\n".join(captured.output)
        self.assertIn("client_duration_raw=10000", logs)
        self.assertIn("client_duration_ms=10000", logs)
        self.assertIn("cloudinary_duration_raw=None", logs)
        self.assertIn("Cloudinary resource and upload response durations are missing", logs)

    def test_upload_duration_is_used_when_resource_duration_is_missing(self):
        session = self._create_sample_session(count=2, language="en")
        session_id = session["sessionId"]
        session_doc = self.sessions_store[ObjectId(session_id)]
        public_id = "aihustle-lms/mock_interview_recording/student/session/upload-duration"
        session_doc["startedAt"] = datetime.now(timezone.utc) - timedelta(seconds=10)
        session_doc["pendingRecording"] = {"publicId": public_id, "segmentIndex": 1}

        with patch(
            "student_api.mock_interview_views.get_media_metadata",
            return_value={"format": "webm", "bytes": 1_000_000, "duration": None},
        ):
            response = self._request(
                "post",
                f"/api/mock-interviews/sessions/{session_id}/recording/complete",
                {
                    "publicId": public_id,
                    "segmentIndex": 1,
                    "mimeType": "video/webm;codecs=vp8,opus",
                    "bytes": 1_000_000,
                    "durationMs": 10_000,
                    "uploadedDurationSeconds": 10.25,
                },
                format="json",
            )

        self.assertEqual(response.status_code, 200, response.json())
        self.assertEqual(session_doc["recordings"][-1]["duration"], 10.25)

    def test_recording_metadata_mismatch_names_invalid_field_and_allows_clean_retry(self):
        session = self._create_sample_session(count=2, language="en")
        session_id = session["sessionId"]
        session_doc = self.sessions_store[ObjectId(session_id)]
        session_doc["startedAt"] = datetime.now(timezone.utc) - timedelta(seconds=10)
        public_id = "aihustle-lms/mock_interview_recording/student/session/metadata-mismatch"
        session_doc["pendingRecording"] = {"publicId": public_id, "segmentIndex": 1}

        with (
            patch(
                "student_api.mock_interview_views.get_media_metadata",
                return_value={"format": "webm", "bytes": 1_000_000, "duration": 2.0},
            ),
            patch("student_api.mock_interview_views.delete_media") as delete_media,
        ):
            response = self._request(
                "post",
                f"/api/mock-interviews/sessions/{session_id}/recording/complete",
                {
                    "publicId": public_id,
                    "segmentIndex": 1,
                    "mimeType": "video/webm;codecs=vp8,opus",
                    "bytes": 999_999,
                    "durationMs": 2000,
                },
                format="json",
            )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["invalidFields"], ["bytes"])
        self.assertIn("bytes", response.json()["message"])
        self.assertTrue(response.json()["retryUpload"])
        self.assertIsNone(self.sessions_store[ObjectId(session_id)]["pendingRecording"])
        delete_media.assert_called_once_with(public_id, "video", delivery_type="authenticated")

    def test_submit_requires_a_saved_interview_recording(self):
        session = self._create_sample_session(count=2, language="en")
        session_id = session["sessionId"]
        self.sessions_store[ObjectId(session_id)]["recordings"] = []

        response = self._request(
            "post",
            f"/api/mock-interviews/sessions/{session_id}/submit",
            {"answers": {"q-1": "A valid answer", "q-2": ""}},
            format="json",
        )
        self.assertEqual(response.status_code, 409)
        self.assertIn("recording", response.json()["message"].lower())

    def test_submit_does_not_start_a_second_concurrent_evaluation(self):
        session = self._create_sample_session(count=2, language="en")
        session_id = session["sessionId"]
        session_doc = self.sessions_store[ObjectId(session_id)]
        session_doc["status"] = "evaluating"
        session_doc["evaluationStartedAt"] = datetime.now(timezone.utc)

        with patch("student_api.mock_interview_views.genai.Client") as gemini_client:
            response = self._request(
                "post",
                f"/api/mock-interviews/sessions/{session_id}/submit",
                {"answers": {"q-1": "A valid answer", "q-2": ""}},
                format="json",
            )
        self.assertEqual(response.status_code, 409)
        gemini_client.assert_not_called()

    def test_submit_validates_invalid_answers_and_preserves_answers_on_gemini_failure(self):
        from django.test import override_settings

        session = self._create_sample_session(count=2, language="fr")
        session_id = session["sessionId"]
        question_ids = [q["id"] for q in session["questions"]]

        # Missing/empty/unknown answers fail cleanly with 400.
        for bad_payload in [
            {},
            {"answers": "not-a-dict"},
            {"answers": {"q-1": "   ", "q-2": ""}},
            {"answers": {"unknown-q": "Valid text"}},
            {"answers": {"q-1": 12345}},
        ]:
            bad_res = self._request(
                "post",
                f"/api/mock-interviews/sessions/{session_id}/submit",
                bad_payload,
                format="json",
            )
            self.assertEqual(bad_res.status_code, 400)
            self.assertIn("message", bad_res.json())

        # Gemini invalid JSON failure preserves submitted answers in MongoDB for retry.
        failing_client = MagicMock()
        failing_client.models.generate_content.return_value = SimpleNamespace(text="{invalid")
        answers = {"q-1": "J'utilise des index composés sur MongoDB et des tests d'intégration.", "q-2": ""}
        with (
            override_settings(GEMINI_API_KEY="test-key", GEMINI_MODEL="gemini-3.5-flash-lite"),
            patch("student_api.mock_interview_views.genai.Client", return_value=failing_client),
        ):
            fail_res = self._request(
                "post",
                f"/api/mock-interviews/sessions/{session_id}/submit",
                {"answers": answers},
                format="json",
            )
        self.assertEqual(fail_res.status_code, 502)

        # Verify session endpoint returns the preserved answers and non-completed status.
        reloaded = self._request("get", f"/api/mock-interviews/sessions/{session_id}")
        self.assertEqual(reloaded.status_code, 200)
        self.assertEqual(reloaded.json()["status"], "evaluation_failed")
        self.assertEqual(reloaded.json()["submittedAnswers"]["q-1"], answers["q-1"])
        self.assertFalse(reloaded.json()["hasEvaluation"])

        # Retry succeeds after Gemini recovers.
        recovery_client = MagicMock()
        recovery_client.models.generate_content.return_value = SimpleNamespace(
            text=self._mock_evaluation_payload(question_ids, overall_score=74, language="fr")
        )
        with (
            override_settings(GEMINI_API_KEY="test-key", GEMINI_MODEL="gemini-3.5-flash-lite"),
            patch("student_api.mock_interview_views.genai.Client", return_value=recovery_client),
        ):
            retry_res = self._request(
                "post",
                f"/api/mock-interviews/sessions/{session_id}/submit",
                {"answers": answers},
                format="json",
            )
        self.assertEqual(retry_res.status_code, 200)
        self.assertEqual(retry_res.json()["language"], "fr")
        self.assertEqual(retry_res.json()["overallScore"], 74)
        self.assertIn("Prompt", recovery_client.models.generate_content.call_args.kwargs["contents"])
        self.assertIn("French", recovery_client.models.generate_content.call_args.kwargs["contents"])

    def test_submit_follows_updated_global_language_for_evaluation(self):
        from django.test import override_settings

        # Create session while website language is English.
        session = self._create_sample_session(count=2, language="en")
        session_id = session["sessionId"]
        question_ids = [q["id"] for q in session["questions"]]

        # Student toggles website language to French before submitting answers.
        eval_client = MagicMock()
        eval_client.models.generate_content.return_value = SimpleNamespace(
            text=self._mock_evaluation_payload(question_ids, overall_score=80, language="fr")
        )
        answers = {
            "q-1": "J'utilise des files de messages et la mise en cache Redis.",
            "q-2": "J'ai documenté l'incident et automatisé les tests de régression.",
        }
        with (
            override_settings(GEMINI_API_KEY="test-key", GEMINI_MODEL="gemini-3.5-flash-lite"),
            patch("student_api.mock_interview_views.genai.Client", return_value=eval_client),
        ):
            submit_res = self._request(
                "post",
                f"/api/mock-interviews/sessions/{session_id}/submit",
                {"answers": answers, "language": "fr"},
                format="json",
            )

        self.assertEqual(submit_res.status_code, 200)
        self.assertEqual(submit_res.json()["language"], "fr")
        self.assertIn("French", eval_client.models.generate_content.call_args.kwargs["contents"])

        results_res = self._request("get", f"/api/mock-interviews/sessions/{session_id}/results")
        self.assertEqual(results_res.status_code, 200)
        self.assertEqual(results_res.json()["language"], "fr")

    def test_explain_question_requires_ownership_caches_result_and_supports_languages(self):
        import json as _json
        from django.test import override_settings

        session = self._create_sample_session(count=2, language="en")
        session_id = session["sessionId"]

        # Unauthenticated rejected.
        self.assertEqual(
            APIClient().post(
                f"/api/mock-interviews/sessions/{session_id}/questions/q-1/explain",
                {},
                format="json",
            ).status_code,
            401,
        )

        # Missing question returns 404.
        self.assertEqual(
            self._request(
                "post",
                f"/api/mock-interviews/sessions/{session_id}/questions/q-999/explain",
                {},
                format="json",
            ).status_code,
            404,
        )

        # Another student cannot explain someone else's session question.
        other_token = jwt.encode(
            {"sub": str(self.other_user_id), "role": "student", "type": "access"},
            settings.SECRET_KEY,
            algorithm="HS256",
        )
        other_client = APIClient()
        other_client.credentials(HTTP_AUTHORIZATION=f"Bearer {other_token}")
        other_user = {**self.user_document, "_id": self.other_user_id}
        with (
            patch("authentication.jwt.collection", return_value=SimpleNamespace(find_one=lambda q: other_user)),
            patch("student_api.mock_interview_views.collection", side_effect=self._collections),
        ):
            self.assertEqual(
                other_client.post(
                    f"/api/mock-interviews/sessions/{session_id}/questions/q-1/explain",
                    {},
                    format="json",
                ).status_code,
                404,
            )

        # Generates and caches explanation in French when requested.
        explain_client = MagicMock()
        explain_client.models.generate_content.return_value = SimpleNamespace(
            text=_json.dumps({
                "explanation": "Expliquez comment vous structurez votre API et gérez la montée en charge.",
            })
        )
        with (
            override_settings(GEMINI_API_KEY="test-key", GEMINI_MODEL="gemini-3.5-flash-lite"),
            patch("student_api.mock_interview_views.genai.Client", return_value=explain_client),
        ):
            res = self._request(
                "post",
                f"/api/mock-interviews/sessions/{session_id}/questions/q-1/explain",
                {"language": "fr"},
                format="json",
            )
        self.assertEqual(res.status_code, 200)
        self.assertFalse(res.json()["cached"])
        self.assertEqual(res.json()["language"], "fr")
        self.assertIn("French", explain_client.models.generate_content.call_args.kwargs["contents"])

        # Subsequent call returns cached explanation without invoking Gemini again.
        with (
            override_settings(GEMINI_API_KEY="test-key"),
            patch("student_api.mock_interview_views.genai.Client") as cached_client_cls,
        ):
            cached_res = self._request(
                "post",
                f"/api/mock-interviews/sessions/{session_id}/questions/q-1/explain",
                {"language": "fr"},
                format="json",
            )
        self.assertEqual(cached_res.status_code, 200)
        self.assertTrue(cached_res.json()["cached"])
        cached_client_cls.assert_not_called()

    def test_interviewer_gender_and_experience_are_persisted_and_defaulted_safely(self):
        from django.test import override_settings

        gen_client = MagicMock()
        gen_client.models.generate_content.return_value = SimpleNamespace(
            text=self._mock_gemini_payload(2, interview_type="technical", difficulty="beginner", language="en")
        )
        with (
            override_settings(GEMINI_API_KEY="test-key", GEMINI_MODEL="gemini-3.5-flash-lite"),
            patch("student_api.mock_interview_views.genai.Client", return_value=gen_client),
        ):
            res = self._request(
                "post",
                "/api/mock-interviews/generate-questions",
                {
                    "jobRole": "Frontend Developer",
                    "experience": "entry",
                    "interviewType": "technical",
                    "difficulty": "beginner",
                    "language": "en",
                    "duration": "2",
                    "answerMode": "voice",
                    "interviewerExperience": "voice",
                    "interviewerGender": "female",
                },
                format="json",
            )
        self.assertEqual(res.status_code, 201)
        self.assertEqual(res.json()["setup"]["interviewerGender"], "female")
        self.assertEqual(res.json()["setup"]["interviewerExperience"], "voice")

        detail_res = self._request("get", f"/api/mock-interviews/sessions/{res.json()['sessionId']}")
        self.assertEqual(detail_res.status_code, 200)
        self.assertEqual(detail_res.json()["setup"]["interviewerGender"], "female")
        self.assertEqual(detail_res.json()["setup"]["interviewerExperience"], "voice")

        # When omitted, safely defaults to character / female.
        with (
            override_settings(GEMINI_API_KEY="test-key", GEMINI_MODEL="gemini-3.5-flash-lite"),
            patch("student_api.mock_interview_views.genai.Client", return_value=gen_client),
        ):
            default_res = self._request(
                "post",
                "/api/mock-interviews/generate-questions",
                {
                    "jobRole": "Frontend Developer",
                    "experience": "entry",
                    "interviewType": "technical",
                    "difficulty": "beginner",
                    "language": "fr",
                    "duration": "2",
                },
                format="json",
            )
        self.assertEqual(default_res.status_code, 201)
        self.assertEqual(default_res.json()["setup"]["interviewerGender"], "female")
        self.assertEqual(default_res.json()["setup"]["interviewerExperience"], "character")

    def test_answer_drafts_persist_and_history_is_private(self):
        session = self._create_sample_session(count=2)
        session_id = session["sessionId"]
        question_id = session["questions"][0]["id"]

        saved = self._request(
            "post",
            f"/api/mock-interviews/sessions/{session_id}/answers",
            {"questionId": question_id, "answer": "A concise answer."},
            format="json",
        )
        self.assertEqual(saved.status_code, 200)
        self.assertTrue(saved.json()["saved"])

        restored = self._request("get", f"/api/mock-interviews/sessions/{session_id}")
        self.assertEqual(restored.status_code, 200)
        self.assertEqual(restored.json()["draftAnswers"][question_id], "A concise answer.")

        invalid_question = self._request(
            "post",
            f"/api/mock-interviews/sessions/{session_id}/answers",
            {"questionId": "not-a-session-question", "answer": "Answer"},
            format="json",
        )
        self.assertEqual(invalid_question.status_code, 400)

        foreign_id = ObjectId()
        self.sessions_store[foreign_id] = {
            "_id": foreign_id,
            "studentId": str(self.other_user_id),
            "createdAt": datetime.now(timezone.utc),
            "jobRole": "Private role",
            "status": "completed",
        }
        history = self._request("get", "/api/mock-interviews/sessions")
        self.assertEqual(history.status_code, 200)
        self.assertEqual(len(history.json()["interviews"]), 1)
        self.assertEqual(history.json()["interviews"][0]["sessionId"], session_id)
        self.assertEqual(history.json()["interviews"][0]["status"], "in_progress")

        session_doc = next(
            item for item in self.sessions_store.values() if str(item["_id"]) == session_id
        )
        session_doc["status"] = "completed"
        rejected = self._request(
            "post",
            f"/api/mock-interviews/sessions/{session_id}/answers",
            {"questionId": question_id, "answer": "Changed after completion."},
            format="json",
        )
        self.assertEqual(rejected.status_code, 409)

class MockInterviewRecordingMemoryCursor:
    def __init__(self, documents):
        self.documents = list(documents)

    def sort(self, field, direction):
        self.documents.sort(
            key=lambda document: document.get(field) or datetime.min.replace(tzinfo=timezone.utc),
            reverse=direction < 0,
        )
        return self

    def limit(self, count):
        self.documents = self.documents[:count]
        return self

    def __iter__(self):
        return iter(self.documents)


class MockInterviewRecordingMemoryCollection:
    def __init__(self, documents=()):
        self.documents = {document["_id"]: dict(document) for document in documents}

    @staticmethod
    def _matches(document, query):
        return all(document.get(field) == value for field, value in query.items())

    def find_one(self, query):
        document = self.documents.get(query.get("_id"))
        if document is None or not self._matches(document, query):
            return None
        return dict(document)

    def find(self, query):
        return MockInterviewRecordingMemoryCursor(
            dict(document)
            for document in self.documents.values()
            if self._matches(document, query)
        )

    def insert_one(self, document):
        if document["_id"] in self.documents:
            raise DuplicateKeyError("duplicate recording")
        self.documents[document["_id"]] = dict(document)
        return SimpleNamespace(inserted_id=document["_id"])

    def update_one(self, query, update):
        document = self.documents.get(query.get("_id"))
        if document is None or not self._matches(document, query):
            return SimpleNamespace(matched_count=0, modified_count=0)
        updated = {**document, **update.get("$set", {})}
        self.documents[document["_id"]] = updated
        return SimpleNamespace(matched_count=1, modified_count=1)

    def delete_one(self, query):
        document = self.documents.get(query.get("_id"))
        if document is None or not self._matches(document, query):
            return SimpleNamespace(deleted_count=0)
        del self.documents[document["_id"]]
        return SimpleNamespace(deleted_count=1)


class MockInterviewRecordingApiTests(SimpleTestCase):
    def setUp(self):
        self.user_id = ObjectId()
        self.other_user_id = ObjectId()
        self.session_id = ObjectId()
        self.recording_id = str(uuid.uuid4())
        self.client = APIClient()
        self.user = SimpleNamespace(id=self.user_id, role="student", is_authenticated=True)
        self.other_user = SimpleNamespace(id=self.other_user_id, role="student", is_authenticated=True)
        self.collections = {
            "mock_interview_sessions": MockInterviewRecordingMemoryCollection([{
                "_id": self.session_id,
                "studentId": str(self.user_id),
                "jobRole": "Mobile App Developer",
            }]),
            "mock_interview_recordings": MockInterviewRecordingMemoryCollection(),
        }

    def _collection(self, name):
        return self.collections[name]

    def _request(self, method, path, *, user=None, **kwargs):
        self.client.force_authenticate(user=user or self.user)
        with (
            patch(
                "student_api.mock_interview_views.collection",
                side_effect=self._collection,
            ),
            patch("student_api.views.hustler_access_error", return_value=None),
        ):
            return getattr(self.client, method)(path, **kwargs)

    @staticmethod
    def _recording_file():
        return SimpleUploadedFile(
            "interview.webm",
            b"\x1aE\xdf\xa3recording-data",
            content_type="video/webm",
        )

    @staticmethod
    def _cloudinary_metadata():
        return {
            "secureUrl": (
                "https://res.cloudinary.com/test/video/authenticated/"
                "v123/aihustle-lms/mock_interview_recording/student/asset.webm"
            ),
            "publicId": "aihustle-lms/mock_interview_recording/student/asset",
            "resourceType": "video",
            "format": "webm",
            "bytes": 18,
            "duration": 42.5,
            "version": 123,
        }

    def test_upload_uses_owned_session_and_saves_recording_metadata(self):
        with patch(
            "student_api.mock_interview_views.upload_media",
            return_value=self._cloudinary_metadata(),
        ) as upload:
            response = self._request(
                "post",
                "/api/mock-interviews/recordings",
                data={
                    "recordingId": self.recording_id,
                    "sessionId": str(self.session_id),
                    "durationMs": "42500",
                    "recording": self._recording_file(),
                },
                format="multipart",
            )

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["recordingId"], self.recording_id)
        self.assertEqual(response.json()["uploadStatus"], "complete")
        record = self.collections["mock_interview_recordings"].documents[self.recording_id]
        self.assertEqual(record["studentId"], str(self.user_id))
        self.assertEqual(record["sessionId"], str(self.session_id))
        self.assertEqual(record["interviewRole"], "Mobile App Developer")
        self.assertEqual(record["durationMs"], 42500)
        self.assertEqual(record["cloudinaryUrl"], self._cloudinary_metadata()["secureUrl"])
        self.assertEqual(record["uploadStatus"], "complete")
        upload.assert_called_once()
        self.assertEqual(upload.call_args.args[1], "mock_interview_recording")
        self.assertEqual(upload.call_args.kwargs["owner_id"], str(self.user_id))
        self.assertEqual(len(upload.call_args.kwargs["idempotency_key"]), 64)

    def test_upload_failure_is_saved_and_same_recording_can_be_retried(self):
        with patch(
            "student_api.mock_interview_views.upload_media",
            side_effect=[CloudinaryStorageError("offline"), self._cloudinary_metadata()],
        ) as upload:
            failed = self._request(
                "post",
                "/api/mock-interviews/recordings",
                data={
                    "recordingId": self.recording_id,
                    "sessionId": str(self.session_id),
                    "durationMs": "42500",
                    "recording": self._recording_file(),
                },
                format="multipart",
            )
            retried = self._request(
                "post",
                "/api/mock-interviews/recordings",
                data={
                    "recordingId": self.recording_id,
                    "sessionId": str(self.session_id),
                    "durationMs": "42500",
                    "recording": self._recording_file(),
                },
                format="multipart",
            )

        self.assertEqual(failed.status_code, 503)
        self.assertEqual(failed.json()["uploadStatus"], "failed")
        self.assertEqual(retried.status_code, 200)
        self.assertEqual(retried.json()["uploadStatus"], "complete")
        record = self.collections["mock_interview_recordings"].documents[self.recording_id]
        self.assertEqual(record["uploadStatus"], "complete")
        self.assertEqual(
            upload.call_args_list[0].kwargs["idempotency_key"],
            upload.call_args_list[1].kwargs["idempotency_key"],
        )

    def test_listing_and_playback_urls_are_owner_scoped(self):
        now = datetime.now(timezone.utc)
        self.collections["mock_interview_recordings"].insert_one({
            "_id": self.recording_id,
            "recordingId": self.recording_id,
            "studentId": str(self.user_id),
            "sessionId": str(self.session_id),
            "interviewRole": "Mobile App Developer",
            "recordedAt": now,
            "durationMs": 42500,
            "uploadStatus": "complete",
            "publicId": self._cloudinary_metadata()["publicId"],
            "format": "webm",
            "version": 123,
        })

        with patch(
            "student_api.mock_interview_views.create_signed_video_delivery_url",
            return_value="https://res.cloudinary.com/signed-video",
        ) as sign_url:
            listed = self._request("get", "/api/mock-interviews/recordings")
            file_response = self._request(
                "get",
                f"/api/mock-interviews/recordings/{self.recording_id}/file",
            )
            download_response = self._request(
                "get",
                f"/api/mock-interviews/recordings/{self.recording_id}/file?download=true",
            )
            other_user_list = self._request(
                "get",
                "/api/mock-interviews/recordings",
                user=self.other_user,
            )
            other_user_file = self._request(
                "get",
                f"/api/mock-interviews/recordings/{self.recording_id}/file",
                user=self.other_user,
            )

        self.assertEqual(listed.status_code, 200)
        self.assertEqual(len(listed.json()["recordings"]), 1)
        self.assertEqual(
            listed.json()["recordings"][0]["interviewRole"],
            "Mobile App Developer",
        )
        self.assertTrue(listed.json()["recordings"][0]["recordingDateTime"].endswith("Z"))
        self.assertEqual(
            listed.json()["recordings"][0]["thumbnailUrl"],
            "https://res.cloudinary.com/signed-video",
        )
        self.assertEqual(file_response.json()["url"], "https://res.cloudinary.com/signed-video")
        self.assertEqual(download_response.status_code, 200)
        self.assertTrue(sign_url.call_args_list[2].kwargs["attachment"])
        self.assertEqual(other_user_list.json()["recordings"], [])
        self.assertEqual(other_user_file.status_code, 404)
        self.assertEqual(sign_url.call_count, 3)

    def test_listing_keeps_recordings_visible_when_thumbnail_signing_fails(self):
        now = datetime.now(timezone.utc)
        self.collections["mock_interview_recordings"].insert_one({
            "_id": self.recording_id,
            "recordingId": self.recording_id,
            "studentId": str(self.user_id),
            "sessionId": str(self.session_id),
            "interviewRole": "Mobile App Developer",
            "recordedAt": now,
            "durationMs": 42500,
            "uploadStatus": "complete",
            "publicId": self._cloudinary_metadata()["publicId"],
            "format": "webm",
            "version": 123,
        })

        with patch(
            "student_api.mock_interview_views.create_signed_video_delivery_url",
            side_effect=CloudinaryStorageError("thumbnail service unavailable"),
        ):
            response = self._request("get", "/api/mock-interviews/recordings")

        self.assertEqual(response.status_code, 200)
        recording = response.json()["recordings"][0]
        self.assertEqual(recording["recordingId"], self.recording_id)
        self.assertEqual(recording["interviewRole"], "Mobile App Developer")
        self.assertEqual(recording["thumbnailUrl"], "")

    def test_listing_returns_json_error_when_mongo_configuration_is_missing(self):
        with patch(
            "student_api.mock_interview_views.collection",
            side_effect=RuntimeError("MONGODB_URI is not configured."),
        ), patch("student_api.views.hustler_access_error", return_value=None):
            self.client.force_authenticate(user=self.user)
            response = self.client.get("/api/mock-interviews/recordings")

        self.assertEqual(response.status_code, 503)
        self.assertEqual(
            response.json()["message"],
            "Interview recordings could not be loaded. Please try again.",
        )

    def test_delete_removes_cloudinary_asset_and_owned_metadata(self):
        self.collections["mock_interview_recordings"].insert_one({
            "_id": self.recording_id,
            "studentId": str(self.user_id),
            "sessionId": str(self.session_id),
            "uploadStatus": "complete",
            "publicId": self._cloudinary_metadata()["publicId"],
        })

        with patch("student_api.mock_interview_views.delete_media") as delete_media:
            response = self._request(
                "delete",
                f"/api/mock-interviews/recordings/{self.recording_id}",
            )
            forbidden = self._request(
                "delete",
                f"/api/mock-interviews/recordings/{self.recording_id}",
                user=self.other_user,
            )

        self.assertEqual(response.status_code, 204)
        self.assertEqual(forbidden.status_code, 404)
        self.assertNotIn(self.recording_id, self.collections["mock_interview_recordings"].documents)
        delete_media.assert_called_once_with(self._cloudinary_metadata()["publicId"], "video")

    def test_upload_rejects_another_students_session_before_cloudinary(self):
        with patch("student_api.mock_interview_views.upload_media") as upload:
            response = self._request(
                "post",
                "/api/mock-interviews/recordings",
                data={
                    "recordingId": self.recording_id,
                    "sessionId": str(ObjectId()),
                    "durationMs": "42500",
                    "recording": self._recording_file(),
                },
                format="multipart",
            )

        self.assertEqual(response.status_code, 404)
        upload.assert_not_called()
