import base64
from copy import deepcopy
from datetime import datetime, timezone
import smtplib
from types import SimpleNamespace
from unittest.mock import patch

from bson import ObjectId
from django.core import mail
from django.test import SimpleTestCase, override_settings
from rest_framework.test import APIClient

from authentication.services import issue_token_pair


class InMemoryCursor:
    def __init__(self, docs):
        self.docs = list(docs)

    def sort(self, key_or_list, direction=None):
        if isinstance(key_or_list, str):
            specs = [(key_or_list, direction or 1)]
        else:
            specs = list(key_or_list)
        for key, dir_val in reversed(specs):
            self.docs.sort(
                key=lambda item: item.get(key) or datetime.min.replace(tzinfo=timezone.utc),
                reverse=(dir_val == -1),
            )
        return self

    def __iter__(self):
        return iter(deepcopy(self.docs))


def _matches(doc, query):
    for key, expected in query.items():
        if key == "$or":
            if not any(_matches(doc, sub) for sub in expected):
                return False
            continue
        if key == "$and":
            if not all(_matches(doc, sub) for sub in expected):
                return False
            continue
        actual = doc.get(key)
        if isinstance(expected, dict):
            if "$in" in expected:
                if actual not in expected["$in"]:
                    return False
            if "$ne" in expected:
                if actual == expected["$ne"]:
                    return False
        elif actual != expected:
            return False
    return True


def _apply_projection(doc, projection):
    if not projection:
        return deepcopy(doc)
    result = deepcopy(doc)
    includes = {k: v for k, v in projection.items() if v}
    excludes = {k: v for k, v in projection.items() if not v}
    if includes:
        projected = {"_id": result["_id"]} if "_id" in result else {}
        for key in includes:
            if key in result:
                projected[key] = result[key]
        return projected
    for key in excludes:
        if "." in key:
            parent, child = key.split(".", 1)
            if isinstance(result.get(parent), dict):
                result[parent].pop(child, None)
        else:
            result.pop(key, None)
    return result


class InMemoryCollection:
    def __init__(self, initial=None):
        self.docs = [deepcopy(item) for item in (initial or [])]

    def create_index(self, *args, **kwargs):
        return "idx"

    def find_one(self, query=None, projection=None):
        query = query or {}
        for doc in self.docs:
            if _matches(doc, query):
                return _apply_projection(doc, projection)
        return None

    def find(self, query=None, projection=None):
        query = query or {}
        matched = [
            _apply_projection(doc, projection)
            for doc in self.docs
            if _matches(doc, query)
        ]
        return InMemoryCursor(matched)

    def insert_one(self, doc):
        stored = deepcopy(doc)
        stored.setdefault("_id", ObjectId())
        self.docs.append(stored)
        return SimpleNamespace(inserted_id=stored["_id"])

    def find_one_and_update(
        self, query, update, projection=None, return_document=None
    ):
        for idx, doc in enumerate(self.docs):
            if _matches(doc, query):
                updated = deepcopy(doc)
                if "$set" in update:
                    for key, value in update["$set"].items():
                        updated[key] = deepcopy(value)
                if "$unset" in update:
                    for key in update["$unset"]:
                        updated.pop(key, None)
                if "$push" in update:
                    for key, value in update["$push"].items():
                        updated.setdefault(key, []).append(deepcopy(value))
                self.docs[idx] = updated
                return _apply_projection(updated, projection)
        return None


@override_settings(
    EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend",
    EMAIL_HOST="smtp.gmail.com",
    EMAIL_HOST_USER="support-sender@example.com",
    EMAIL_HOST_PASSWORD="app-password",
    DEFAULT_FROM_EMAIL="support-sender@example.com",
    SUPPORT_EMAIL="support@aihustle.example",
)
class SupportAndComplaintsTests(SimpleTestCase):
    def setUp(self):
        self.client = APIClient()
        self.college_id = ObjectId()
        self.other_college_id = ObjectId()
        self.student_1 = {
            "_id": ObjectId(),
            "name": "Alice Learner",
            "fullName": "Alice Learner",
            "email": "alice@example.com",
            "username": "alice.learner",
            "role": "student",
            "accountType": "hustler",
            "studentType": "independent",
            "status": "approved",
            "approvalStatus": "approved",
            "is_active": True,
        }
        self.student_2 = {
            "_id": ObjectId(),
            "name": "Bob College",
            "fullName": "Bob College",
            "email": "bob@example.com",
            "username": "bob.college",
            "role": "student",
            "accountType": "external",
            "studentType": "college",
            "studentId": "CLG-2026-01",
            "collegeId": self.college_id,
            "is_active": True,
        }
        self.main_admin = {
            "_id": ObjectId(),
            "name": "Main Admin",
            "fullName": "Main Admin",
            "email": "mainadmin@example.com",
            "role": "main_admin",
            "is_active": True,
        }
        self.college_admin = {
            "_id": ObjectId(),
            "name": "College Admin",
            "fullName": "College Admin",
            "email": "collegeadmin@example.com",
            "role": "college_admin",
            "collegeId": self.college_id,
            "is_active": True,
        }
        self.other_college_admin = {
            "_id": ObjectId(),
            "name": "Other College Admin",
            "fullName": "Other College Admin",
            "email": "otheradmin@example.com",
            "role": "college_admin",
            "collegeId": self.other_college_id,
            "is_active": True,
        }
        self.collections = {
            "users": InMemoryCollection(
                [
                    self.student_1,
                    self.student_2,
                    self.main_admin,
                    self.college_admin,
                    self.other_college_admin,
                ]
            ),
            "supporttickets": InMemoryCollection(),
            "complaints": InMemoryCollection(),
            "feedback": InMemoryCollection(),
        }
        self.jwt_patcher = patch(
            "authentication.jwt.collection", side_effect=self._collection
        )
        self.support_service_patcher = patch(
            "support.services.collection", side_effect=self._collection
        )
        self.support_view_patcher = patch(
            "support.views.collection", side_effect=self._collection
        )
        self.feedback_view_patcher = patch(
            "support.feedback_views.collection", side_effect=self._collection
        )
        self.jwt_patcher.start()
        self.support_service_patcher.start()
        self.support_view_patcher.start()
        self.feedback_view_patcher.start()
        self.addCleanup(self.jwt_patcher.stop)
        self.addCleanup(self.support_service_patcher.stop)
        self.addCleanup(self.support_view_patcher.stop)
        self.addCleanup(self.feedback_view_patcher.stop)

    def _collection(self, name):
        return self.collections[name]

    def _auth_headers(self, user):
        pair = issue_token_pair(user)
        return {"HTTP_AUTHORIZATION": f"Bearer {pair['access']}"}

    def test_email_support_profile_and_send_and_admin_reply_flow(self):
        profile_res = self.client.get(
            "/api/complaints/profile", **self._auth_headers(self.student_1)
        )
        self.assertEqual(profile_res.status_code, 200)
        self.assertEqual(profile_res.json()["student"]["email"], "alice@example.com")
        self.assertEqual(profile_res.json()["supportEmail"], "support@aihustle.example")

        send_res = self.client.post(
            "/api/complaints/email-support",
            {
                "subject": "Cannot access module video",
                "message": "The lesson video fails to load on my dashboard.",
            },
            format="json",
            **self._auth_headers(self.student_1),
        )
        self.assertEqual(send_res.status_code, 201)
        body = send_res.json()
        self.assertTrue(body["emailSent"])
        self.assertEqual(body["supportEmail"], "support@aihustle.example")
        self.assertEqual(body["complaint"]["source"], "Email Support")
        self.assertEqual(body["complaint"]["status"], "Unsolved")
        self.assertEqual(len(mail.outbox), 1)
        self.assertEqual(mail.outbox[0].to, ["support@aihustle.example"])
        self.assertEqual(mail.outbox[0].reply_to, ["alice@example.com"])
        self.assertIn("Cannot access module video", mail.outbox[0].subject)
        self.assertIn("AIHustle Support", mail.outbox[0].alternatives[0][0])
        self.assertEqual(mail.outbox[0].alternatives[0][1], "text/html")
        self.assertIn("The lesson video fails to load", mail.outbox[0].body)

        complaint_db_id = body["complaint"]["id"]
        admin_list = self.client.get(
            "/api/complaints/admin", **self._auth_headers(self.main_admin)
        )
        self.assertEqual(admin_list.status_code, 200)
        self.assertEqual(len(admin_list.json()["complaints"]), 1)

        admin_reply = self.client.post(
            f"/api/complaints/admin/{complaint_db_id}/replies",
            {"message": "We refreshed your course media access. Please check now."},
            format="json",
            **self._auth_headers(self.main_admin),
        )
        self.assertEqual(admin_reply.status_code, 200)
        self.assertTrue(admin_reply.json()["emailSent"])
        self.assertEqual(len(mail.outbox), 2)
        self.assertEqual(mail.outbox[1].to, ["alice@example.com"])

        status_res = self.client.patch(
            f"/api/complaints/admin/{complaint_db_id}/status",
            {"status": "Solved"},
            format="json",
            **self._auth_headers(self.main_admin),
        )
        self.assertEqual(status_res.status_code, 200)
        self.assertEqual(status_res.json()["complaint"]["status"], "Solved")

        mine_res = self.client.get(
            "/api/complaints/mine", **self._auth_headers(self.student_1)
        )
        self.assertEqual(mine_res.status_code, 200)
        self.assertEqual(len(mine_res.json()["complaints"]), 1)
        self.assertEqual(mine_res.json()["complaints"][0]["status"], "Solved")
        self.assertEqual(len(mine_res.json()["complaints"][0]["replies"]), 1)

    @patch(
        "support.services.EmailMultiAlternatives.send",
        side_effect=smtplib.SMTPException("SMTP unavailable"),
    )
    def test_email_support_saves_request_when_smtp_fails(self, mock_send):
        res = self.client.post(
            "/api/complaints/email-support",
            {
                "subject": "Urgent login issue",
                "message": "I get an unexpected error while signing in.",
            },
            format="json",
            **self._auth_headers(self.student_1),
        )
        self.assertEqual(res.status_code, 201)
        self.assertFalse(res.json()["emailSent"])
        self.assertIn("could not be sent", res.json()["message"])
        self.assertEqual(res.json()["supportEmail"], "support@aihustle.example")
        self.assertEqual(len(self.collections["complaints"].docs), 1)

    def test_email_support_rejects_header_injection_and_non_students(self):
        bad_subject = self.client.post(
            "/api/complaints/email-support",
            {
                "subject": "Line1\r\nBcc: attacker@example.com",
                "message": "This message has a bad subject header.",
            },
            format="json",
            **self._auth_headers(self.student_1),
        )
        self.assertEqual(bad_subject.status_code, 400)

        admin_attempt = self.client.post(
            "/api/complaints/email-support",
            {
                "subject": "Admin attempt",
                "message": "Admins should not submit student email support.",
            },
            format="json",
            **self._auth_headers(self.main_admin),
        )
        self.assertEqual(admin_attempt.status_code, 403)

    def test_support_ticket_full_student_and_admin_lifecycle(self):
        png_bytes = b"\x89PNG\r\n\x1a\n" + b"0" * 32
        create_res = self.client.post(
            "/api/support/tickets",
            {
                "subject": "Quiz score missing",
                "category": "Assignments and Results",
                "priority": "High",
                "description": "My completed quiz score does not show in the results tab.",
                "attachment": {
                    "fileName": "screenshot.png",
                    "contentType": "image/png",
                    "data": base64.b64encode(png_bytes).decode("ascii"),
                },
            },
            format="json",
            **self._auth_headers(self.student_2),
        )
        self.assertEqual(create_res.status_code, 201)
        created_ticket = create_res.json()["ticket"]
        ticket_id = created_ticket["ticketId"]
        self.assertTrue(ticket_id.startswith("LMS-"))
        self.assertEqual(created_ticket["status"], "Open")
        self.assertNotIn("data", created_ticket["attachment"])

        # Another student cannot view student_2's ticket
        other_list = self.client.get(
            "/api/support/tickets/mine", **self._auth_headers(self.student_1)
        )
        self.assertEqual(other_list.status_code, 200)
        self.assertEqual(other_list.json()["tickets"], [])

        other_detail = self.client.get(
            f"/api/support/tickets/mine/{ticket_id}",
            **self._auth_headers(self.student_1),
        )
        self.assertEqual(other_detail.status_code, 404)

        # Student_2 sees their ticket after logging back in (fresh token)
        mine_res = self.client.get(
            "/api/support/tickets/mine", **self._auth_headers(self.student_2)
        )
        self.assertEqual(mine_res.status_code, 200)
        self.assertEqual(len(mine_res.json()["tickets"]), 1)
        self.assertEqual(mine_res.json()["tickets"][0]["ticketId"], ticket_id)

        # Download attachment as owner
        att_id = created_ticket["attachment"]["id"]
        att_res = self.client.get(
            f"/api/support/tickets/mine/{ticket_id}/attachment?id={att_id}",
            **self._auth_headers(self.student_2),
        )
        self.assertEqual(att_res.status_code, 200)
        self.assertEqual(att_res.content, png_bytes)

        # Unrelated college admin cannot see student_2's ticket
        wrong_college_list = self.client.get(
            "/api/support/admin/tickets",
            **self._auth_headers(self.other_college_admin),
        )
        self.assertEqual(wrong_college_list.status_code, 200)
        self.assertEqual(wrong_college_list.json()["tickets"], [])

        # Main admin views ticket and replies
        admin_list = self.client.get(
            "/api/support/admin/tickets", **self._auth_headers(self.main_admin)
        )
        self.assertEqual(admin_list.status_code, 200)
        self.assertEqual(len(admin_list.json()["tickets"]), 1)
        self.assertEqual(
            admin_list.json()["tickets"][0]["requester"]["email"], "bob@example.com"
        )

        admin_reply = self.client.post(
            f"/api/support/admin/tickets/{ticket_id}/replies",
            {"message": "Please share the lesson name so we can re-sync your score."},
            format="json",
            **self._auth_headers(self.main_admin),
        )
        self.assertEqual(admin_reply.status_code, 200)
        self.assertEqual(admin_reply.json()["ticket"]["status"], "Waiting for User")

        # Student sees admin reply and replies back -> transitions to In Progress
        student_detail = self.client.get(
            f"/api/support/tickets/mine/{ticket_id}",
            **self._auth_headers(self.student_2),
        )
        self.assertEqual(student_detail.status_code, 200)
        self.assertEqual(student_detail.json()["ticket"]["status"], "Waiting for User")
        self.assertEqual(len(student_detail.json()["ticket"]["replies"]), 1)
        self.assertEqual(
            student_detail.json()["ticket"]["replies"][0]["authorRole"], "admin"
        )

        student_reply = self.client.post(
            f"/api/support/tickets/mine/{ticket_id}/replies",
            {"message": "It is Lesson 3: Prompt Engineering Basics."},
            format="json",
            **self._auth_headers(self.student_2),
        )
        self.assertEqual(student_reply.status_code, 200)
        self.assertEqual(student_reply.json()["ticket"]["status"], "In Progress")
        self.assertEqual(len(student_reply.json()["ticket"]["replies"]), 2)

        # College admin updates status to Resolved
        resolve_res = self.client.patch(
            f"/api/support/admin/tickets/{ticket_id}/status",
            {"status": "Resolved"},
            format="json",
            **self._auth_headers(self.college_admin),
        )
        self.assertEqual(resolve_res.status_code, 200)
        self.assertEqual(resolve_res.json()["ticket"]["status"], "Resolved")

        # Replies are blocked once resolved
        closed_reply = self.client.post(
            f"/api/support/tickets/mine/{ticket_id}/replies",
            {"message": "One more question"},
            format="json",
            **self._auth_headers(self.student_2),
        )
        self.assertEqual(closed_reply.status_code, 409)

    def test_feedback_submission_admin_listing_search_and_reply_flow(self):
        # Unauthenticated access is blocked
        unauth = self.client.get("/api/feedback/admin")
        self.assertEqual(unauth.status_code, 401)

        # Student submits feedback
        submit_1 = self.client.post(
            "/api/feedback/",
            {"message": "The new Python quizzes are very helpful!"},
            format="json",
            **self._auth_headers(self.student_1),
        )
        self.assertEqual(submit_1.status_code, 201)
        fb_1 = submit_1.json()["feedback"]
        self.assertEqual(fb_1["requester"]["fullName"], "Alice Learner")
        self.assertEqual(fb_1["requester"]["email"], "alice@example.com")

        submit_2 = self.client.post(
            "/api/feedback",
            {"message": "Please add dark mode notes export."},
            format="json",
            **self._auth_headers(self.student_2),
        )
        self.assertEqual(submit_2.status_code, 201)

        # Empty feedback rejected
        bad_submit = self.client.post(
            "/api/feedback/",
            {"message": "   "},
            format="json",
            **self._auth_headers(self.student_1),
        )
        self.assertEqual(bad_submit.status_code, 400)

        # Students and college admins cannot access /api/feedback/admin
        self.assertEqual(
            self.client.get(
                "/api/feedback/admin", **self._auth_headers(self.student_1)
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client.get(
                "/api/feedback/admin", **self._auth_headers(self.college_admin)
            ).status_code,
            403,
        )

        # Main admin retrieves all feedback
        admin_list = self.client.get(
            "/api/feedback/admin", **self._auth_headers(self.main_admin)
        )
        self.assertEqual(admin_list.status_code, 200)
        self.assertEqual(len(admin_list.json()["feedback"]), 2)

        # Main admin searches by student name, email, and feedback content
        by_name = self.client.get(
            "/api/feedback/admin?search=Alice", **self._auth_headers(self.main_admin)
        )
        self.assertEqual(len(by_name.json()["feedback"]), 1)
        by_email = self.client.get(
            "/api/feedback/admin?search=bob@example.com",
            **self._auth_headers(self.main_admin),
        )
        self.assertEqual(len(by_email.json()["feedback"]), 1)
        by_content = self.client.get(
            "/api/feedback/admin?search=dark%20mode",
            **self._auth_headers(self.main_admin),
        )
        self.assertEqual(len(by_content.json()["feedback"]), 1)

        # Main admin replies to feedback
        reply_res = self.client.post(
            f"/api/feedback/admin/{fb_1['_id']}/replies",
            {"message": "Thanks Alice! Glad you enjoy the quizzes."},
            format="json",
            **self._auth_headers(self.main_admin),
        )
        self.assertEqual(reply_res.status_code, 200)
        self.assertEqual(len(reply_res.json()["feedback"]["replies"]), 1)
        self.assertEqual(
            reply_res.json()["feedback"]["replies"][0]["authorRole"], "main_admin"
        )

        # Student sees only their own feedback and the admin reply
        mine_res = self.client.get(
            "/api/feedback/mine", **self._auth_headers(self.student_1)
        )
        self.assertEqual(mine_res.status_code, 200)
        self.assertEqual(len(mine_res.json()["feedback"]), 1)
        self.assertEqual(len(mine_res.json()["feedback"][0]["replies"]), 1)

