from datetime import datetime, timedelta, timezone
import hashlib
import re
import smtplib

import jwt
from bson import ObjectId
from cryptography.hazmat.primitives.asymmetric import rsa
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from urllib.parse import parse_qs
from io import StringIO
from django.conf import settings
from django.contrib.auth.hashers import check_password, make_password
from django.core.management import call_command
from django.test import SimpleTestCase, override_settings
from rest_framework.test import APIClient

from authentication.jwt import AuthenticatedUser
from authentication.approval import is_hustler_account, normalize_account_type
from authentication.google_oauth import (
    GoogleOAuthError,
    authenticate_google_authorization_code,
)
from authentication.services import (
    EmailVerificationConfigurationError,
    EmailVerificationDeliveryError,
    EmailVerificationRateLimitError,
    GoogleHustlerAccountConflict,
    HustlerAccessDenied,
    HustlerAccountNotFound,
    authenticate_user,
    consume_registration_email_verification,
    create_user,
    get_google_hustler,
    create_privileged_user,
    issue_token_pair,
    register_google_hustler,
    refresh_access_token,
    send_registration_email_code,
    verify_registration_email_code,
)
from pymongo.errors import DuplicateKeyError
from authentication.permissions import (
    IsMainAdmin,
    IsCollegeAdmin,
)


class AuthenticationTests(SimpleTestCase):
    def setUp(self):
        self.client = APIClient()

    def test_legacy_hustler_account_types_normalize_without_reclassifying_college_students(self):
        for value in ("external", "independent", "hustler"):
            user = {"role": "student", "accountType": value}
            self.assertTrue(is_hustler_account(user))
            self.assertEqual(normalize_account_type(user), "hustler")

        college_student = {
            "role": "student",
            "accountType": "external",
            "studentType": "college",
        }
        self.assertFalse(is_hustler_account(college_student))
        self.assertEqual(normalize_account_type(college_student), "external")
        self.assertFalse(is_hustler_account({"role": "main_admin", "accountType": "hustler"}))

    @patch("authentication.management.commands.normalize_hustler_account_types.collection")
    def test_hustler_type_migration_is_dry_run_unless_explicitly_applied(self, collection):
        users = collection.return_value
        users.count_documents.return_value = 2
        output = StringIO()

        call_command("normalize_hustler_account_types", stdout=output)

        self.assertIn("Found 2", output.getvalue())
        users.update_many.assert_not_called()

    @patch("authentication.views.issue_token_pair", return_value={"access": "access", "refresh": "refresh"})
    @patch("authentication.views.create_user")
    def test_student_registration_rejects_privilege_escalation(self, create_user, issue_tokens):
        create_user.return_value = {
            "_id": ObjectId(),
            "name": "Student",
            "email": "student@example.com",
            "role": "student",
            "password_hash": "must-not-leak",
        }
        response = self.client.post(
            "/api/auth/register/",
            {
                "name": "Student",
                "email": "student@example.com",
                "password": "secure-password",
                "confirmPassword": "secure-password",
                "username": "student",
                "emailVerificationToken": "verified-token",
                "role": "main_admin",
            },
            format="json",
        )

        self.assertEqual(response.status_code, 400)
        create_user.assert_not_called()

    def test_registration_does_not_silently_discard_referral_code(self):
        response = self.client.post(
            "/api/auth/register/",
            {
                "fullName": "Student",
                "email": "student@example.com",
                "username": "student",
                "password": "secure-password",
                "confirmPassword": "secure-password",
                "emailVerificationToken": "verified-token",
                "role": "student",
                "accountType": "hustler",
                "referralCode": "REFERRAL-123",
            },
            format="json",
        )

        self.assertEqual(response.status_code, 501)
        self.assertIn("Referral-code", response.json()["message"])

    @patch("student_api.views.collection")
    def test_referral_validation_route_returns_json_for_an_invalid_code(self, collection):
        collection.return_value.find_one.return_value = None
        response = self.client.post(
            "/api/referrals/validate",
            {"code": "REFERRAL-123"},
            format="json",
        )

        self.assertEqual(response.status_code, 400)
        self.assertFalse(response.json()["valid"])

    @patch("authentication.services.collection")
    def test_duplicate_email_is_rejected(self, collection):
        users = collection.return_value
        users.create_index.return_value = "email_1"
        users.insert_one.side_effect = DuplicateKeyError("duplicate")

        with self.assertRaisesRegex(ValueError, "already in use"):
            create_user(
                name="Student",
                email="duplicate@example.com",
                password="secure-password",
                role="student",
                username="duplicate",
            )

    @patch("authentication.services.collection")
    def test_login_accepts_correct_password_and_rejects_incorrect_password(self, collection):
        password_hash = make_password("secure-password")
        user = {
            "_id": ObjectId(),
            "email": "student@example.com",
            "role": "student",
            "is_active": True,
            "password_hash": password_hash,
        }
        collection.return_value.find_one.return_value = user

        self.assertIsNotNone(
            authenticate_user("student@example.com", "secure-password")
        )
        self.assertIsNone(
            authenticate_user("student@example.com", "wrong-password")
        )

    @patch("authentication.services.collection")
    def test_rejected_legacy_account_can_return_approval_status_after_password_check(
        self, collection
    ):
        user = {
            "_id": ObjectId(),
            "email": "student@example.com",
            "role": "student",
            "accountType": "external",
            "approvalStatus": "rejected",
            "status": "rejected",
            "is_active": False,
            "password_hash": make_password("secure-password"),
        }
        collection.return_value.find_one.return_value = user

        self.assertIs(
            authenticate_user("student@example.com", "secure-password"),
            user,
        )
        self.assertIsNone(
            authenticate_user("student@example.com", "wrong-password")
        )

    @patch("authentication.services.create_main_admin_notification")
    @patch("authentication.services.collection")
    def test_create_user_marks_account_as_hustler(self, collection, create_notification):
        users = collection.return_value
        users.insert_one.return_value.inserted_id = ObjectId()

        user = create_user(
            name="External Learner",
            email="learner@example.com",
            password="secure-password",
            username="external.learner",
        )

        stored_user = users.insert_one.call_args.args[0]
        self.assertEqual(user["accountType"], "hustler")
        self.assertEqual(user["studentType"], "independent")
        self.assertEqual(stored_user["accountType"], "hustler")
        self.assertEqual(stored_user["username"], "external.learner")
        self.assertEqual(stored_user["approvalStatus"], "pending")
        self.assertEqual(stored_user["status"], "pending")
        create_notification.assert_called_once_with(
            event_key=f"hustler-registration:{user['_id']}",
            notification_type="independent_student_registered",
            title="New Hustler registration",
            message=(
                "External Learner (learner@example.com) submitted a Hustler registration "
                "awaiting administrator approval."
            ),
            metadata={"studentId": str(user["_id"])},
        )

    @patch("authentication.services.collection")
    def test_google_login_does_not_create_an_account_for_a_new_email(self, collection):
        users = collection.return_value
        users.find_one.return_value = None
        with self.assertRaisesRegex(HustlerAccountNotFound, "Account not found. Please sign up."):
            get_google_hustler({"email": "new-google@example.com"})
        users.insert_one.assert_not_called()
        users.update_one.assert_not_called()

    @patch("authentication.services.collection")
    def test_google_login_accepts_a_pending_hustler(self, collection):
        pending_user = {
            "_id": ObjectId(),
            "email": "pending-google@example.com",
            "role": "student",
            "accountType": "hustler",
            "studentType": "independent",
            "status": "pending",
            "approvalStatus": "pending",
            "is_active": True,
        }
        collection.return_value.find_one.return_value = pending_user

        result = get_google_hustler({"email": "pending-google@example.com"})

        self.assertIs(result, pending_user)

    @patch("authentication.services.collection")
    def test_create_main_admin_stores_username_and_hashed_password(self, collection):
        users = collection.return_value
        users.insert_one.return_value.inserted_id = ObjectId()

        user = create_privileged_user(
            name="System Admin",
            email="ADMIN@example.com",
            username="Platform.Admin",
            password="long-admin-password",
            role="main_admin",
        )

        stored_user = users.insert_one.call_args.args[0]
        self.assertEqual(user["username"], "platform.admin")
        self.assertEqual(user["email"], "admin@example.com")
        self.assertNotEqual(stored_user["password_hash"], "long-admin-password")
        self.assertTrue(check_password("long-admin-password", stored_user["password_hash"]))
        users.create_index.assert_any_call(
            [("role", 1)],
            unique=True,
            partialFilterExpression={"role": "main_admin"},
            name="main_admin_role_unique",
        )

    @patch("authentication.services.collection")
    def test_create_main_admin_rejects_an_existing_main_admin(self, collection):
        users = collection.return_value
        users.insert_one.side_effect = DuplicateKeyError(
            "duplicate key",
            details={
                "keyPattern": {"role": 1},
                "keyValue": {"role": "main_admin"},
            },
        )

        with self.assertRaisesRegex(ValueError, "A main_admin account already exists"):
            create_privileged_user(
                name="Another Admin",
                email="another-admin@example.com",
                username="another.admin",
                password="long-admin-password",
                role="main_admin",
            )

    @patch("authentication.views.issue_token_pair")
    @patch("authentication.services.collection")
    def test_main_admin_login_verifies_password_and_rejects_invalid_password(
        self, collection, issue_tokens
    ):
        admin = {
            "_id": ObjectId(),
            "name": "System Admin",
            "email": "admin@example.com",
            "username": "platform.admin",
            "role": "main_admin",
            "is_active": True,
            "password_hash": make_password("long-admin-password"),
        }
        collection.return_value.find_one.return_value = admin
        issue_tokens.return_value = {"access": "admin-access", "refresh": "admin-refresh"}

        valid_response = self.client.post(
            "/api/auth/login/",
            {
                "identifier": "PLATFORM.ADMIN",
                "password": "long-admin-password",
                "role": "main_admin",
            },
            format="json",
        )
        email_response = self.client.post(
            "/api/auth/login/",
            {
                "identifier": "ADMIN@example.com",
                "password": "long-admin-password",
                "role": "main_admin",
            },
            format="json",
        )
        invalid_response = self.client.post(
            "/api/auth/login/",
            {
                "identifier": "platform.admin",
                "password": "wrong-password",
                "role": "main_admin",
            },
            format="json",
        )
        inactive_admin = {**admin, "is_active": False}
        collection.return_value.find_one.return_value = inactive_admin
        inactive_response = self.client.post(
            "/api/auth/login/",
            {
                "identifier": "platform.admin",
                "password": "long-admin-password",
                "role": "main_admin",
            },
            format="json",
        )
        collection.return_value.find_one.return_value = None
        missing_response = self.client.post(
            "/api/auth/login/",
            {
                "identifier": "missing.admin",
                "password": "long-admin-password",
                "role": "main_admin",
            },
            format="json",
        )

        self.assertEqual(valid_response.status_code, 200)
        self.assertEqual(email_response.status_code, 200)
        self.assertEqual(valid_response.json()["user"]["role"], "main_admin")
        self.assertEqual(invalid_response.status_code, 401)
        self.assertEqual(inactive_response.status_code, 401)
        self.assertEqual(missing_response.status_code, 401)
        self.assertEqual(
            invalid_response.json()["message"],
            "Invalid email or password.",
        )
        self.assertEqual(
            collection.return_value.find_one.call_args_list[0].args[0],
            {"$or": [{"email": "platform.admin"}, {"username": "platform.admin"}]},
        )
        self.assertEqual(
            collection.return_value.find_one.call_args_list[1].args[0],
            {"$or": [{"email": "admin@example.com"}, {"username": "admin@example.com"}]},
        )
        self.assertEqual(issue_tokens.call_count, 2)

    @patch("authentication.services.collection")
    @patch("authentication.services.create_user")
    def test_google_registration_creates_a_pending_hustler(self, create, collection):
        users = collection.return_value
        users.find_one.side_effect = (None, None)
        pending_user = {
            "_id": ObjectId(),
            "email": "new-google@example.com",
            "role": "student",
            "accountType": "hustler",
            "studentType": "independent",
            "status": "pending",
            "approvalStatus": "pending",
        }
        create.return_value = pending_user

        result = register_google_hustler({
            "email": "new-google@example.com",
            "name": "Google Learner",
        })

        self.assertIs(result, pending_user)
        self.assertEqual(create.call_args.kwargs["role"], "student")
        self.assertEqual(create.call_args.kwargs["username"], "new-google")

    @patch("authentication.services.collection")
    @patch("authentication.services.create_user")
    def test_google_registration_rejects_an_existing_approved_hustler(
        self, create, collection
    ):
        existing_user = {
            "_id": ObjectId(),
            "email": "existing@example.com",
            "role": "student",
            "accountType": "hustler",
            "status": "approved",
            "approvalStatus": "approved",
        }
        collection.return_value.find_one.return_value = existing_user

        with self.assertRaisesRegex(GoogleHustlerAccountConflict, "Please log in"):
            register_google_hustler({"email": "existing@example.com"})

        create.assert_not_called()

    @patch("authentication.services.collection")
    def test_google_does_not_convert_existing_non_hustler_account(self, collection):
        existing_user = {
            "_id": ObjectId(),
            "email": "institutional@example.com",
            "role": "student",
            "accountType": "institutional",
            "is_active": True,
        }
        collection.return_value.find_one.return_value = existing_user

        with self.assertRaisesRegex(GoogleHustlerAccountConflict, "not linked to a Hustler"):
            get_google_hustler({"email": "institutional@example.com"})

    @patch("authentication.services.collection")
    def test_google_logs_in_existing_legacy_external_account_without_rewriting_it(self, collection):
        existing_user = {
            "_id": ObjectId(),
            "email": "external@example.com",
            "role": "student",
            "accountType": "external",
            "studentType": "independent",
            "is_active": True,
            "status": "approved",
            "approvalStatus": "approved",
        }
        collection.return_value.find_one.return_value = existing_user

        result = get_google_hustler({"email": "external@example.com"})

        self.assertIs(result, existing_user)
        collection.return_value.update_one.assert_not_called()
        collection.return_value.insert_one.assert_not_called()

    @override_settings(
        EMAIL_HOST="smtp.example.com",
        DEFAULT_FROM_EMAIL="lms@example.com",
        EMAIL_FROM_NAME="AIHustle LMS",
        SUPPORT_EMAIL="support@example.com",
    )
    @patch("authentication.services.EmailMultiAlternatives")
    @patch("authentication.services.collection")
    def test_email_verification_code_is_hashed_and_sent(self, collection, email_class):
        users, challenges = collection.side_effect = (MagicMock(), MagicMock())
        users.find_one.return_value = None
        challenges.find_one.return_value = None
        email_class.return_value.send.return_value = 1

        retry_after = send_registration_email_code("Learner@Example.com")

        stored_challenge = challenges.update_one.call_args.args[1]["$set"]
        plain_body = email_class.call_args.kwargs["body"]
        html_body = email_class.return_value.attach_alternative.call_args.args[0]
        sent_code = re.search(r"\b(\d{6})\b", plain_body).group(1)
        self.assertEqual(retry_after, 60)
        self.assertEqual(stored_challenge["email"], "learner@example.com")
        self.assertNotEqual(stored_challenge["code_hash"], sent_code)
        self.assertTrue(check_password(sent_code, stored_challenge["code_hash"]))
        self.assertIn(sent_code, html_body)
        self.assertEqual(email_class.return_value.attach_alternative.call_args.args[1], "text/html")
        self.assertIn("expires in 10 minutes", plain_body)
        self.assertNotIn("<a ", html_body)
        self.assertEqual(
            email_class.call_args.kwargs["from_email"],
            "AIHustle LMS <lms@example.com>",
        )
        self.assertEqual(
            email_class.call_args.kwargs["reply_to"],
            ["support@example.com"],
        )
        self.assertEqual(
            email_class.call_args.kwargs["headers"]["Precedence"],
            "transaction",
        )
        self.assertEqual(
            email_class.call_args.kwargs["headers"]["Auto-Submitted"],
            "auto-generated",
        )

    @patch("authentication.services.collection")
    def test_email_verification_returns_one_time_registration_token(self, collection):
        challenge = {
            "_id": ObjectId(),
            "code_hash": make_password("123456"),
            "attempts": 0,
        }
        challenges = collection.return_value
        challenges.find_one.return_value = challenge
        challenges.update_one.return_value.modified_count = 1

        token = verify_registration_email_code("learner@example.com", "123456")

        update = challenges.update_one.call_args.args[1]
        self.assertTrue(token)
        self.assertEqual(
            update["$set"]["verified_token_hash"],
            hashlib.sha256(token.encode("utf-8")).hexdigest(),
        )
        self.assertNotIn("code_hash", update["$set"])

    @patch("authentication.services.collection")
    def test_registration_verification_token_is_consumed_once(self, collection):
        token = "verification-token"
        collection.return_value.delete_one.return_value.deleted_count = 1

        self.assertTrue(
            consume_registration_email_verification(
                "learner@example.com",
                token,
            )
        )
        self.assertEqual(
            collection.return_value.delete_one.call_args.args[0][
                "verified_token_hash"
            ],
            hashlib.sha256(token.encode("utf-8")).hexdigest(),
        )

    def test_jwt_pair_contains_role_and_identifies_user(self):
        user = {
            "_id": ObjectId(),
            "role": "college_admin",
            "email": "college@example.com",
        }

        pair = issue_token_pair(user)

        access_payload = jwt.decode(
            pair["access"],
            settings.SECRET_KEY,
            algorithms=["HS256"],
        )
        refresh_payload = jwt.decode(
            pair["refresh"],
            settings.SECRET_KEY,
            algorithms=["HS256"],
        )
        self.assertEqual(access_payload["role"], "college_admin")
        self.assertEqual(refresh_payload["type"], "refresh")
        self.assertEqual(access_payload["type"], "access")

    def test_invalid_access_token_is_rejected(self):
        response = self.client.get(
            "/api/auth/me/",
            HTTP_AUTHORIZATION="Bearer invalid-token",
        )

        self.assertEqual(response.status_code, 401)

    def test_refresh_token_cannot_be_used_as_access_token(self):
        user = {"_id": ObjectId(), "role": "student"}
        pair = issue_token_pair(user)

        response = self.client.get(
            "/api/auth/me/",
            HTTP_AUTHORIZATION=f"Bearer {pair['refresh']}",
        )

        self.assertEqual(response.status_code, 401)

    @patch("authentication.views.issue_token_pair")
    @patch("authentication.views.authenticate_user")
    def test_login_accepts_username_and_returns_token_pair(
        self, authenticate, issue_tokens
    ):
        user = {
            "_id": ObjectId(),
            "name": "Learner",
            "email": "learner@example.com",
            "username": "learner",
            "role": "student",
            "accountType": "external",
            "studentType": "independent",
            "is_active": True,
            "status": "approved",
            "approvalStatus": "approved",
        }
        authenticate.return_value = user
        issue_tokens.return_value = {"access": "access", "refresh": "refresh"}

        response = self.client.post(
            "/api/auth/login/",
            {"identifier": "learner", "password": "secure-password", "role": "student"},
            format="json",
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["refresh"], "refresh")
        self.assertEqual(response.json()["user"]["accountType"], "hustler")
        authenticate.assert_called_once_with(
            email="learner",
            password="secure-password",
        )

    @patch("authentication.views.issue_token_pair")
    @patch("authentication.views.authenticate_user")
    def test_main_admin_login_accepts_username(
        self, authenticate, issue_tokens
    ):
        admin = {
            "_id": ObjectId(),
            "name": "System Admin",
            "email": "admin@example.com",
            "username": "platform.admin",
            "role": "main_admin",
            "is_active": True,
        }
        authenticate.return_value = admin
        issue_tokens.return_value = {"access": "admin-access", "refresh": "admin-refresh"}

        response = self.client.post(
            "/api/auth/login/",
            {
                "identifier": "platform.admin",
                "password": "long-admin-password",
                "role": "main_admin",
            },
            format="json",
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["user"]["role"], "main_admin")
        self.assertEqual(response.json()["user"]["username"], "platform.admin")
        self.assertEqual(response.json()["token"], "admin-access")

    @patch("authentication.views.authenticate_user", return_value=None)
    def test_main_admin_login_rejects_unknown_username(self, authenticate):
        response = self.client.post(
            "/api/auth/login/",
            {"identifier": "missing-admin", "password": "incorrect", "role": "main_admin"},
            format="json",
        )

        self.assertEqual(response.status_code, 401)

    @patch("authentication.views.authenticate_user", return_value=None)
    def test_main_admin_login_rejects_incorrect_password(self, authenticate):
        response = self.client.post(
            "/api/auth/login/",
            {"identifier": "platform.admin", "password": "incorrect", "role": "main_admin"},
            format="json",
        )

        self.assertEqual(response.status_code, 401)
        authenticate.assert_called_once_with(
            email="platform.admin",
            password="incorrect",
        )

    @patch("authentication.views.issue_token_pair")
    @patch("authentication.views.authenticate_user")
    def test_student_cannot_use_main_admin_login(self, authenticate, issue_tokens):
        authenticate.return_value = {
            "_id": ObjectId(),
            "name": "Learner",
            "email": "learner@example.com",
            "username": "learner",
            "role": "student",
            "is_active": True,
        }

        response = self.client.post(
            "/api/auth/login/",
            {"identifier": "learner", "password": "secure-password", "role": "main_admin"},
            format="json",
        )

        self.assertEqual(response.status_code, 401)
        issue_tokens.assert_not_called()

    @patch("authentication.views.issue_token_pair")
    @patch("authentication.views.authenticate_user")
    def test_instructor_cannot_use_main_admin_login(self, authenticate, issue_tokens):
        authenticate.return_value = {
            "_id": ObjectId(),
            "name": "Instructor",
            "email": "instructor@example.com",
            "username": "instructor",
            "role": "instructor",
            "is_active": True,
        }

        response = self.client.post(
            "/api/auth/login/",
            {
                "identifier": "instructor",
                "password": "secure-password",
                "role": "main_admin",
            },
            format="json",
        )

        self.assertEqual(response.status_code, 401)
        issue_tokens.assert_not_called()

    @patch("authentication.views.refresh_access_token", return_value="new-access")
    @patch("authentication.views.collection")
    def test_refresh_returns_user_and_preserves_refresh_token(
        self, collection, refresh_access
    ):
        user = {
            "_id": ObjectId(),
            "name": "Learner",
            "email": "learner@example.com",
            "username": "learner",
            "role": "student",
            "accountType": "external",
            "studentType": "independent",
            "is_active": True,
            "status": "approved",
            "approvalStatus": "approved",
        }
        collection.return_value.find_one.return_value = user
        pair = issue_token_pair(user)

        response = self.client.post(
            "/api/auth/refresh/",
            {"refresh": pair["refresh"]},
            format="json",
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["token"], "new-access")
        self.assertEqual(response.json()["refresh"], pair["refresh"])
        self.assertEqual(response.json()["user"]["accountType"], "hustler")
        refresh_access.assert_called_once_with(pair["refresh"])

    def test_expired_access_token_returns_a_refreshable_authentication_error(self):
        user_id = ObjectId()
        expired_token = jwt.encode(
            {
                "sub": str(user_id),
                "type": "access",
                "role": "main_admin",
                "exp": datetime.now(timezone.utc) - timedelta(seconds=1),
            },
            settings.SECRET_KEY,
            algorithm="HS256",
        )

        response = self.client.get(
            "/api/auth/me/",
            HTTP_AUTHORIZATION=f"Bearer {expired_token}",
        )

        self.assertEqual(response.status_code, 401)
        self.assertEqual(response.json()["detail"], "Invalid or expired access token.")

    @patch("authentication.jwt.collection")
    def test_student_dashboard_session_returns_user_envelope(self, collection):
        user = {
            "_id": ObjectId(),
            "name": "Learner",
            "email": "learner@example.com",
            "username": "learner",
            "role": "student",
            "accountType": "external",
            "studentType": "independent",
            "is_active": True,
            "status": "active",
            "approvalStatus": "approved",
        }
        collection.return_value.find_one.return_value = user
        pair = issue_token_pair(user)

        response = self.client.get(
            "/api/auth/dashboard/student",
            HTTP_AUTHORIZATION=f"Bearer {pair['access']}",
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["user"]["role"], "student")
        self.assertEqual(response.json()["user"]["accountType"], "hustler")
        self.assertEqual(response.json()["user"]["isActive"], True)

    @patch("authentication.jwt.collection")
    def test_student_dashboard_rejects_mismatched_role(self, collection):
        user = {
            "_id": ObjectId(),
            "email": "admin@example.com",
            "name": "Admin",
            "role": "main_admin",
            "is_active": True,
        }
        collection.return_value.find_one.return_value = user
        pair = issue_token_pair(user)

        response = self.client.get(
            "/api/auth/dashboard/student",
            HTTP_AUTHORIZATION=f"Bearer {pair['access']}",
        )

        self.assertEqual(response.status_code, 403)

    @patch("authentication.views.issue_token_pair")
    @patch("authentication.views.consume_registration_email_verification", return_value=True)
    @patch("authentication.views.create_user")
    @patch("authentication.views.collection")
    def test_registration_creates_pending_hustler_account_without_tokens(
        self, collection, create_user, consume_verification, issue_tokens
    ):
        collection.return_value.find_one.return_value = None
        user = {
            "_id": ObjectId(),
            "name": "Hustler Learner",
            "email": "learner@example.com",
            "username": "external.learner",
            "role": "student",
            "accountType": "external",
            "studentType": "independent",
            "status": "pending",
            "approvalStatus": "pending",
            "is_active": True,
        }
        create_user.return_value = user

        response = self.client.post(
            "/api/auth/register/",
            {
                "fullName": "Hustler Learner",
                "email": "learner@example.com",
                "username": "external.learner",
                "password": "secure-password",
                "confirmPassword": "secure-password",
                "emailVerificationToken": "verified-token",
                "role": "student",
                "accountType": "hustler",
            },
            format="json",
        )

        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()["user"]["id"], str(user["_id"]))
        self.assertEqual(response.json()["user"]["approvalStatus"], "pending")
        self.assertIn("awaiting administrator approval", response.json()["message"])
        self.assertNotIn("token", response.json())
        self.assertNotIn("access", response.json())
        self.assertNotIn("refresh", response.json())
        consume_verification.assert_called_once_with("learner@example.com", "verified-token")
        issue_tokens.assert_not_called()

    @patch("authentication.views.issue_token_pair")
    @patch("authentication.views.authenticate_user")
    def test_pending_hustlers_can_log_in_but_rejected_hustlers_cannot(
        self, authenticate, issue_tokens
    ):
        issue_tokens.return_value = {
            "access": "pending-access",
            "refresh": "pending-refresh",
            "token_type": "Bearer",
            "expires_in": 1800,
        }
        authenticate.return_value = {
            "_id": ObjectId(),
            "email": "learner@example.com",
            "role": "student",
            "accountType": "external",
            "approvalStatus": "pending",
            "status": "pending",
            "is_active": True,
        }
        pending_response = self.client.post(
            "/api/auth/login/",
            {"identifier": "learner@example.com", "password": "secure-password", "role": "student"},
            format="json",
        )

        self.assertEqual(pending_response.status_code, 200)
        self.assertEqual(pending_response.json()["user"]["approvalStatus"], "pending")
        self.assertEqual(pending_response.json()["access"], "pending-access")
        issue_tokens.assert_called_once()

        authenticate.return_value = {
            "_id": ObjectId(),
            "email": "learner@example.com",
            "role": "student",
            "accountType": "external",
            "approvalStatus": "rejected",
            "status": "rejected",
            "is_active": True,
        }
        rejected_response = self.client.post(
            "/api/auth/login/",
            {"identifier": "learner@example.com", "password": "secure-password", "role": "student"},
            format="json",
        )

        self.assertEqual(rejected_response.status_code, 403)
        self.assertIn("Hustler registration was rejected", rejected_response.json()["message"])
        self.assertEqual(issue_tokens.call_count, 1)

    @patch("authentication.jwt.collection")
    def test_pending_hustler_token_can_open_dashboard_session(self, collection):
        user = {
            "_id": ObjectId(),
            "name": "Pending Learner",
            "email": "pending@example.com",
            "role": "student",
            "accountType": "hustler",
            "studentType": "independent",
            "status": "pending",
            "approvalStatus": "pending",
            "is_active": True,
        }
        collection.return_value.find_one.return_value = user

        pair = issue_token_pair(user)
        response = self.client.get(
            "/api/auth/dashboard/student",
            HTTP_AUTHORIZATION=f"Bearer {pair['access']}",
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["user"]["approvalStatus"], "pending")

    @patch("authentication.services.collection")
    def test_refresh_rejects_hustler_after_approval_is_revoked(self, collection):
        user = {
            "_id": ObjectId(),
            "email": "learner@example.com",
            "role": "student",
            "accountType": "external",
            "approvalStatus": "approved",
            "status": "approved",
            "is_active": True,
        }
        pair = issue_token_pair(user)
        collection.return_value.find_one.return_value = {
            **user,
            "approvalStatus": "rejected",
            "status": "rejected",
        }

        with self.assertRaises(jwt.InvalidTokenError):
            refresh_access_token(pair["refresh"])

    @patch("authentication.services.collection")
    def test_pending_hustler_can_refresh_access_tokens(self, collection):
        user = {
            "_id": ObjectId(),
            "email": "pending@example.com",
            "role": "student",
            "accountType": "hustler",
            "approvalStatus": "pending",
            "status": "pending",
            "is_active": True,
        }
        collection.return_value.find_one.return_value = user
        pair = issue_token_pair(user)

        access = refresh_access_token(pair["refresh"])
        payload = jwt.decode(access, settings.SECRET_KEY, algorithms=["HS256"])

        self.assertEqual(payload["sub"], str(user["_id"]))
        self.assertEqual(payload["type"], "access")

    @patch("authentication.jwt.collection")
    def test_access_token_is_rejected_after_hustler_approval_is_revoked(self, collection):
        user = {
            "_id": ObjectId(),
            "email": "learner@example.com",
            "role": "student",
            "accountType": "external",
            "approvalStatus": "approved",
            "status": "approved",
            "is_active": True,
        }
        pair = issue_token_pair(user)
        collection.return_value.find_one.return_value = {
            **user,
            "approvalStatus": "rejected",
            "status": "rejected",
        }

        response = self.client.get(
            "/api/auth/me/",
            HTTP_AUTHORIZATION=f"Bearer {pair['access']}",
        )

        self.assertEqual(response.status_code, 401)

    def test_main_admin_dashboard_requires_authentication(self):
        response = self.client.get("/api/auth/dashboard/main_admin")

        self.assertEqual(response.status_code, 401)

    @patch("authentication.jwt.collection")
    def test_student_cannot_access_main_admin_dashboard(self, collection):
        student = {
            "_id": ObjectId(),
            "email": "learner@example.com",
            "name": "Learner",
            "role": "student",
            "is_active": True,
        }
        collection.return_value.find_one.return_value = student
        pair = issue_token_pair(student)

        response = self.client.get(
            "/api/auth/dashboard/main_admin",
            HTTP_AUTHORIZATION=f"Bearer {pair['access']}",
        )

        self.assertEqual(response.status_code, 403)

    @patch("authentication.views.collection")
    def test_username_availability_returns_suggestions_for_taken_name(self, collection):
        collection.return_value.find_one.side_effect = [
            {"username": "learner"},
            None,
            None,
            None,
        ]

        response = self.client.get("/api/auth/check-username?username=learner")

        self.assertEqual(response.status_code, 200)
        self.assertFalse(response.json()["available"])
        self.assertEqual(len(response.json()["suggestions"]), 3)

    @patch(
        "authentication.views.send_registration_email_code",
        return_value=60,
    )
    def test_registration_email_send_route(self, send_code):
        response = self.client.post(
            "/api/auth/registration/email/send",
            {"email": "Learner@Example.com"},
            format="json",
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["retryAfterSeconds"], 60)
        self.assertEqual(response.json()["resendAfterSeconds"], 60)
        send_code.assert_called_once_with("learner@example.com")

    @override_settings(EMAIL_HOST="", DEFAULT_FROM_EMAIL="")
    def test_registration_email_send_reports_missing_configuration(self):
        response = self.client.post(
            "/api/auth/registration/email/send",
            {"email": "learner@example.com"},
            format="json",
        )

        self.assertEqual(response.status_code, 503)
        self.assertIn("EMAIL_HOST", response.json()["message"])
        self.assertIn("DEFAULT_FROM_EMAIL", response.json()["message"])

    @override_settings(
        EMAIL_HOST="smtp.gmail.com",
        EMAIL_HOST_USER="sender@gmail.com",
        EMAIL_HOST_PASSWORD="",
        DEFAULT_FROM_EMAIL="sender@gmail.com",
    )
    def test_registration_email_send_requires_gmail_credentials(self):
        with self.assertRaises(EmailVerificationConfigurationError):
            send_registration_email_code("learner@example.com")

    @override_settings(
        EMAIL_HOST="smtp.gmail.com",
        EMAIL_HOST_USER="sender@gmail.com",
        EMAIL_HOST_PASSWORD="app-password",
        DEFAULT_FROM_EMAIL="sender@gmail.com",
        EMAIL_USE_TLS=True,
        EMAIL_USE_SSL=False,
    )
    @patch("authentication.services.EmailMultiAlternatives")
    @patch("authentication.services.collection")
    def test_registration_email_send_handles_smtp_failure_gracefully(
        self, collection, email_class
    ):
        users, challenges = collection.side_effect = (MagicMock(), MagicMock())
        users.find_one.return_value = None
        challenges.find_one.return_value = None
        email_class.return_value.send.side_effect = smtplib.SMTPAuthenticationError(
            535, b"Invalid credentials"
        )

        response = self.client.post(
            "/api/auth/registration/email/send",
            {"email": "learner@example.com"},
            format="json",
        )

        self.assertEqual(response.status_code, 502)
        self.assertEqual(
            response.json()["message"],
            "The verification email could not be sent.",
        )
        challenges.delete_one.assert_called_once()

    @override_settings(
        EMAIL_HOST="smtp.gmail.com",
        EMAIL_HOST_USER="sender@gmail.com",
        EMAIL_HOST_PASSWORD="app-password",
        DEFAULT_FROM_EMAIL="sender@gmail.com",
        EMAIL_USE_TLS=True,
        EMAIL_USE_SSL=False,
    )
    @patch("authentication.services.EmailMultiAlternatives")
    @patch("authentication.services.collection")
    def test_registration_email_resend_enforces_cooldown_and_resets_attempts(
        self, collection, email_class
    ):
        now = datetime.now(timezone.utc)
        users, challenges = collection.side_effect = (MagicMock(), MagicMock())
        users.find_one.return_value = None
        challenges.find_one.return_value = {"sent_at": now - timedelta(seconds=20)}
        email_class.return_value.send.return_value = 1

        response = self.client.post(
            "/api/auth/registration/email/send",
            {"email": "learner@example.com"},
            format="json",
        )

        self.assertEqual(response.status_code, 429)
        self.assertGreaterEqual(response.json()["retryAfterSeconds"], 1)
        email_class.assert_not_called()

        users2, challenges2 = collection.side_effect = (MagicMock(), MagicMock())
        users2.find_one.return_value = None
        challenges2.find_one.return_value = {
            "sent_at": now - timedelta(seconds=75),
            "attempts": 5,
        }

        retry_after = send_registration_email_code("learner@example.com")
        self.assertEqual(retry_after, 60)
        stored = challenges2.update_one.call_args.args[1]["$set"]
        self.assertEqual(stored["attempts"], 0)
        email_class.assert_called_once()

    @patch("authentication.services.collection")
    def test_registration_email_verify_rejects_expired_and_invalid_codes(self, collection):
        challenges = collection.return_value
        challenges.find_one.return_value = None

        response = self.client.post(
            "/api/auth/registration/email/verify",
            {"email": "learner@example.com", "code": "123456"},
            format="json",
        )
        self.assertEqual(response.status_code, 400)
        self.assertIn("invalid or expired", response.json()["message"])

        challenges.find_one.return_value = {
            "_id": ObjectId(),
            "code_hash": make_password("654321"),
            "attempts": 1,
            "expires_at": datetime.now(timezone.utc) - timedelta(seconds=5),
        }
        with self.assertRaisesRegex(ValueError, "invalid or expired"):
            verify_registration_email_code("learner@example.com", "654321")

        challenges.find_one.return_value = {
            "_id": ObjectId(),
            "code_hash": make_password("654321"),
            "attempts": 1,
            "expires_at": datetime.now(timezone.utc) + timedelta(minutes=5),
        }
        with self.assertRaisesRegex(ValueError, "invalid or expired"):
            verify_registration_email_code("learner@example.com", "000000")
        challenges.update_one.assert_called_once()

        challenges.find_one.return_value = {
            "_id": ObjectId(),
            "code_hash": make_password("654321"),
            "attempts": 5,
            "expires_at": datetime.now(timezone.utc) + timedelta(minutes=5),
        }
        with self.assertRaisesRegex(ValueError, "Too many incorrect codes"):
            verify_registration_email_code("learner@example.com", "654321")

    @patch("authentication.views.create_user")
    @patch("authentication.views.consume_registration_email_verification", return_value=False)
    @patch("authentication.views.collection")
    def test_registration_blocks_unverified_or_expired_email_token(
        self, collection, consume_verification, create_user
    ):
        collection.return_value.find_one.return_value = None
        response = self.client.post(
            "/api/auth/register/",
            {
                "fullName": "Hustler Learner",
                "email": "learner@example.com",
                "username": "external.learner",
                "password": "secure-password",
                "confirmPassword": "secure-password",
                "emailVerificationToken": "expired-or-invalid-token",
                "role": "student",
                "accountType": "hustler",
            },
            format="json",
        )

        self.assertEqual(response.status_code, 400)
        self.assertEqual(
            response.json()["message"],
            "Verify this email address before creating an account.",
        )
        create_user.assert_not_called()

    @override_settings(
        EMAIL_HOST="smtp.gmail.com",
        EMAIL_PORT=587,
        EMAIL_USE_TLS=True,
        EMAIL_USE_SSL=False,
        EMAIL_HOST_USER="sender@gmail.com",
        EMAIL_HOST_PASSWORD="app-password",
        DEFAULT_FROM_EMAIL="sender@gmail.com",
    )
    @patch("authentication.services.EmailMultiAlternatives")
    def test_complete_email_verification_and_registration_flow(self, email_class):
        email_class.return_value.send.return_value = 1
        users_store = {}
        challenges_store = {}

        class FakeUsersCollection:
            def create_index(self, *args, **kwargs):
                return "idx"

            def find_one(self, query):
                for doc in users_store.values():
                    if "email" in query and doc.get("email") == query["email"]:
                        return doc
                    if "username" in query and doc.get("username") == query["username"]:
                        return doc
                return None

            def insert_one(self, doc):
                oid = ObjectId()
                stored = {**doc, "_id": oid}
                users_store[oid] = stored
                return SimpleNamespace(inserted_id=oid)

        class FakeChallengesCollection:
            def create_index(self, *args, **kwargs):
                return "idx"

            def find_one(self, query):
                doc = challenges_store.get(query.get("email"))
                if not doc:
                    return None
                if "expires_at" in query and "$gt" in query["expires_at"]:
                    if doc["expires_at"] <= query["expires_at"]["$gt"]:
                        return None
                return dict(doc)

            def update_one(self, query, update, upsert=False):
                doc = None
                if "email" in query:
                    doc = challenges_store.get(query["email"])
                elif "_id" in query:
                    for candidate in challenges_store.values():
                        if candidate["_id"] == query["_id"]:
                            doc = candidate
                            break
                if doc is None:
                    if not upsert:
                        return SimpleNamespace(modified_count=0)
                    doc = {"_id": ObjectId()}
                if "attempts" in query and "$lt" in query["attempts"]:
                    if doc.get("attempts", 0) >= query["attempts"]["$lt"]:
                        return SimpleNamespace(modified_count=0)
                if "$set" in update:
                    doc.update(update["$set"])
                if "$unset" in update:
                    for key in update["$unset"]:
                        doc.pop(key, None)
                if "$inc" in update:
                    for key, delta in update["$inc"].items():
                        doc[key] = doc.get(key, 0) + delta
                challenges_store[doc["email"]] = doc
                return SimpleNamespace(modified_count=1)

            def delete_one(self, query):
                email = query.get("email")
                doc = challenges_store.get(email)
                if not doc:
                    return SimpleNamespace(deleted_count=0)
                for key, val in query.items():
                    if key == "verified_token_hash" and doc.get(key) != val:
                        return SimpleNamespace(deleted_count=0)
                    if key == "verified_until" and "$gt" in val:
                        if not doc.get("verified_until") or doc["verified_until"] <= val["$gt"]:
                            return SimpleNamespace(deleted_count=0)
                challenges_store.pop(email, None)
                return SimpleNamespace(deleted_count=1)

        fake_users = FakeUsersCollection()
        fake_challenges = FakeChallengesCollection()

        def fake_collection(name):
            if name == "users":
                return fake_users
            if name == "email_verifications":
                return fake_challenges
            raise AssertionError(f"Unexpected collection: {name}")

        with (
            patch("authentication.services.collection", side_effect=fake_collection),
            patch("authentication.views.collection", side_effect=fake_collection),
        ):
            send_response = self.client.post(
                "/api/auth/registration/email/send",
                {"email": "Student@Example.com"},
                format="json",
            )
            self.assertEqual(send_response.status_code, 200)
            self.assertEqual(send_response.json()["retryAfterSeconds"], 60)
            sent_code = re.search(
                r"\b(\d{6})\b",
                email_class.call_args.kwargs["body"],
            ).group(1)

            bad_verify = self.client.post(
                "/api/auth/registration/email/verify",
                {"email": "student@example.com", "code": "000000"},
                format="json",
            )
            if sent_code != "000000":
                self.assertEqual(bad_verify.status_code, 400)

            verify_response = self.client.post(
                "/api/auth/registration/email/verify",
                {"email": "Student@Example.com", "code": sent_code},
                format="json",
            )
            self.assertEqual(verify_response.status_code, 200)
            token = verify_response.json()["emailVerificationToken"]
            self.assertTrue(token)

            register_response = self.client.post(
                "/api/auth/register/",
                {
                    "fullName": "Test Student",
                    "email": "student@example.com",
                    "username": "test.student",
                    "password": "secure-password",
                    "confirmPassword": "secure-password",
                    "emailVerificationToken": token,
                    "role": "student",
                    "accountType": "hustler",
                },
                format="json",
            )
            self.assertEqual(register_response.status_code, 201)
            self.assertEqual(register_response.json()["user"]["email"], "student@example.com")
            self.assertEqual(register_response.json()["user"]["accountType"], "hustler")
            self.assertEqual(len(challenges_store), 0)

    @patch(
        "authentication.views.verify_registration_email_code",
        return_value="one-time-token",
    )
    def test_registration_email_verify_route(self, verify_code):
        response = self.client.post(
            "/api/auth/registration/email/verify",
            {"email": "Learner@Example.com", "code": "123456"},
            format="json",
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["emailVerificationToken"], "one-time-token")
        verify_code.assert_called_once_with("learner@example.com", "123456")

    def test_main_admin_permission_allows_only_main_admin(self):
        view = object()
        request = type("Request", (), {})()
        permission = IsMainAdmin()

        request.user = AuthenticatedUser(
            id="1",
            email="main@example.com",
            name="Main",
            role="main_admin",
        )
        self.assertTrue(permission.has_permission(request, view))

        request.user.role = "college_admin"
        self.assertFalse(permission.has_permission(request, view))

    def test_college_admin_permission_allows_only_college_admin(self):
        permission = IsCollegeAdmin()
        request = type("Request", (), {})()
        request.user = AuthenticatedUser(
            id="1",
            email="college@example.com",
            name="College",
            role="college_admin",
        )

        self.assertTrue(permission.has_permission(request, object()))

        request.user.role = "student"
        self.assertFalse(permission.has_permission(request, object()))


@override_settings(
    GOOGLE_CLIENT_ID="test-google-client-id",
    GOOGLE_CLIENT_SECRET="test-google-client-secret",
)
class GoogleLoginTests(SimpleTestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.google_private_key = rsa.generate_private_key(
            public_exponent=65537,
            key_size=2048,
        )
        cls.google_public_key = cls.google_private_key.public_key()

    def setUp(self):
        self.client = APIClient()
        self.headers = {
            "HTTP_ORIGIN": "http://localhost:5173",
            "HTTP_X_REQUESTED_WITH": "XmlHttpRequest",
        }

    def make_google_id_token(self, email_verified=True):
        now = datetime.now(timezone.utc)
        return jwt.encode(
            {
                "iss": "https://accounts.google.com",
                "aud": settings.GOOGLE_CLIENT_ID,
                "sub": "google-subject",
                "email": "verified@example.com",
                "email_verified": email_verified,
                "iat": now,
                "exp": now + timedelta(minutes=5),
            },
            self.google_private_key,
            algorithm="RS256",
            headers={"kid": "test-key"},
        )

    @patch("authentication.views.issue_token_pair")
    @patch("authentication.views.get_google_hustler")
    @patch("authentication.views.authenticate_google_authorization_code")
    def test_google_login_returns_frontend_token_response(
        self, authenticate_code, get_user, issue_tokens
    ):
        identity = {
            "email": "google-user@example.com",
            "name": "Google User",
            "subject": "google-subject",
        }
        user = {
            "_id": ObjectId(),
            "email": identity["email"],
            "name": identity["name"],
            "role": "student",
            "accountType": "external",
            "studentType": "independent",
            "status": "approved",
            "approvalStatus": "approved",
        }
        authenticate_code.return_value = identity
        get_user.return_value = user
        issue_tokens.return_value = {
            "access": "access-token",
            "refresh": "refresh-token",
            "token_type": "Bearer",
            "expires_in": 1800,
        }

        response = self.client.post(
            "/api/auth/google",
            {
                "code": "authorization-code",
                "role": "student",
                "email": "untrusted@example.com",
            },
            format="json",
            **self.headers,
        )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["token"], "access-token")
        self.assertEqual(response.json()["refresh"], "refresh-token")
        self.assertEqual(response.json()["user"]["email"], identity["email"])
        self.assertEqual(response.json()["user"]["role"], "student")
        self.assertEqual(response.json()["user"]["accountType"], "hustler")
        authenticate_code.assert_called_once_with(
            "authorization-code",
            redirect_uri="http://localhost:5173",
        )
        get_user.assert_called_once_with(identity)
        issue_tokens.assert_called_once_with(user)

    @patch("authentication.views.issue_token_pair")
    @patch("authentication.views.get_google_hustler", side_effect=HustlerAccountNotFound(
        "Account not found. Please sign up."
    ))
    @patch("authentication.views.authenticate_google_authorization_code")
    def test_google_login_missing_account_asks_user_to_sign_up(
        self, authenticate_code, get_user, issue_tokens
    ):
        authenticate_code.return_value = {"email": "new-user@example.com"}

        response = self.client.post(
            "/api/auth/google",
            {"code": "authorization-code", "role": "student"},
            format="json",
            **self.headers,
        )

        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json()["message"], "Account not found. Please sign up.")
        get_user.assert_called_once_with({"email": "new-user@example.com"})
        issue_tokens.assert_not_called()

    @patch("authentication.views.issue_token_pair")
    @patch("authentication.views.get_google_hustler")
    @patch("authentication.views.authenticate_google_authorization_code")
    def test_google_login_allows_pending_and_denies_rejected_accounts(
        self, authenticate_code, get_user, issue_tokens
    ):
        authenticate_code.return_value = {"email": "learner@example.com"}
        pending_user = {
            "_id": ObjectId(),
            "email": "learner@example.com",
            "role": "student",
            "accountType": "hustler",
            "studentType": "independent",
            "status": "pending",
            "approvalStatus": "pending",
            "is_active": True,
        }
        get_user.return_value = pending_user
        issue_tokens.return_value = {
            "access": "pending-access",
            "refresh": "pending-refresh",
            "token_type": "Bearer",
            "expires_in": 1800,
        }

        pending_response = self.client.post(
            "/api/auth/google",
            {"code": "authorization-code", "role": "student"},
            format="json",
            **self.headers,
        )

        self.assertEqual(pending_response.status_code, 200)
        self.assertEqual(pending_response.json()["user"]["approvalStatus"], "pending")
        self.assertEqual(pending_response.json()["access"], "pending-access")
        issue_tokens.assert_called_once_with(pending_user)

        get_user.side_effect = HustlerAccessDenied(
            "This Hustler registration was rejected. Contact an administrator for assistance."
        )
        rejected_response = self.client.post(
            "/api/auth/google",
            {"code": "authorization-code", "role": "student"},
            format="json",
            **self.headers,
        )
        self.assertEqual(rejected_response.status_code, 403)
        self.assertIn("registration was rejected", rejected_response.json()["message"])
        self.assertEqual(issue_tokens.call_count, 1)

    @patch("authentication.views.issue_token_pair")
    @patch("authentication.views.register_google_hustler")
    @patch("authentication.views.authenticate_google_authorization_code")
    def test_google_registration_creates_pending_hustler_without_tokens(
        self, authenticate_code, register_user, issue_tokens
    ):
        authenticate_code.return_value = {
            "email": "new-learner@example.com",
            "name": "New Learner",
        }
        register_user.return_value = {
            "_id": ObjectId(),
            "email": "new-learner@example.com",
            "role": "student",
            "accountType": "hustler",
            "studentType": "independent",
            "status": "pending",
            "approvalStatus": "pending",
            "is_active": True,
        }

        response = self.client.post(
            "/api/auth/google/register",
            {"code": "authorization-code", "role": "student"},
            format="json",
            **self.headers,
        )

        self.assertEqual(response.status_code, 201)
        self.assertEqual(
            response.json()["message"],
            "Your Hustler account was created and is awaiting administrator approval.",
        )
        self.assertEqual(response.json()["user"]["accountType"], "hustler")
        self.assertEqual(response.json()["user"]["approvalStatus"], "pending")
        self.assertNotIn("token", response.json())
        self.assertNotIn("access", response.json())
        self.assertNotIn("refresh", response.json())
        register_user.assert_called_once_with({
            "email": "new-learner@example.com",
            "name": "New Learner",
        })
        issue_tokens.assert_not_called()

    @patch("authentication.views.authenticate_google_authorization_code")
    def test_google_login_rejects_untrusted_origin(self, authenticate_code):
        response = self.client.post(
            "/api/auth/google",
            {"code": "authorization-code"},
            format="json",
            HTTP_ORIGIN="https://attacker.example",
            HTTP_X_REQUESTED_WITH="XmlHttpRequest",
        )

        self.assertEqual(response.status_code, 403)
        authenticate_code.assert_not_called()

    @patch("authentication.views.authenticate_google_authorization_code")
    def test_google_login_requires_google_popup_request_header(self, authenticate_code):
        response = self.client.post(
            "/api/auth/google",
            {"code": "authorization-code"},
            format="json",
            HTTP_ORIGIN="http://localhost:5173",
        )

        self.assertEqual(response.status_code, 403)
        authenticate_code.assert_not_called()

    @patch("authentication.views.authenticate_google_authorization_code")
    def test_google_login_rejects_non_student_role(self, authenticate_code):
        response = self.client.post(
            "/api/auth/google",
            {"code": "authorization-code", "role": "main_admin"},
            format="json",
            **self.headers,
        )

        self.assertEqual(response.status_code, 400)
        authenticate_code.assert_not_called()

    @patch("authentication.google_oauth.PyJWKClient")
    @patch("authentication.google_oauth.urlopen")
    def test_google_authorization_code_is_exchanged_and_identity_verified(
        self, urlopen, jwk_client
    ):
        response = MagicMock()
        response.__enter__.return_value.read.return_value = (
            ('{"id_token":"' + self.make_google_id_token() + '"}').encode("ascii")
        )
        urlopen.return_value = response
        jwk_client.return_value.get_signing_key_from_jwt.return_value = SimpleNamespace(
            key=self.google_public_key
        )

        identity = authenticate_google_authorization_code(
            "authorization-code",
            redirect_uri="http://localhost:5173",
        )

        token_request = urlopen.call_args.args[0]
        token_request_form = parse_qs(token_request.data.decode("ascii"))
        self.assertEqual(token_request_form["code"], ["authorization-code"])
        self.assertEqual(token_request_form["redirect_uri"], ["http://localhost:5173"])
        self.assertTrue(token_request_form.get("client_id"))
        self.assertTrue(token_request_form.get("client_secret"))
        self.assertEqual(identity["email"], "verified@example.com")
        self.assertEqual(identity["subject"], "google-subject")

    @patch("authentication.google_oauth.PyJWKClient")
    @patch("authentication.google_oauth.urlopen")
    def test_google_authorization_code_rejects_unverified_email(
        self, urlopen, jwk_client
    ):
        response = MagicMock()
        response.__enter__.return_value.read.return_value = (
            ('{"id_token":"' + self.make_google_id_token(email_verified=False) + '"}').encode(
                "ascii"
            )
        )
        urlopen.return_value = response
        jwk_client.return_value.get_signing_key_from_jwt.return_value = SimpleNamespace(
            key=self.google_public_key
        )

        with self.assertRaises(GoogleOAuthError):
            authenticate_google_authorization_code(
                "authorization-code",
                redirect_uri="http://localhost:5173",
            )


@override_settings(
    EMAIL_HOST="smtp.gmail.com",
    EMAIL_PORT=587,
    EMAIL_USE_TLS=True,
    EMAIL_USE_SSL=False,
    EMAIL_HOST_USER="noreply@example.com",
    EMAIL_HOST_PASSWORD="app-password",
    DEFAULT_FROM_EMAIL="noreply@example.com",
    EMAIL_BACKEND="django.core.mail.backends.locmem.EmailBackend",
)
class TwoFactorAuthenticationTests(SimpleTestCase):
    def setUp(self):
        self.client = APIClient()
        self.student_id = ObjectId()
        self.users_store = {
            self.student_id: {
                "_id": self.student_id,
                "fullName": "Priya Verma",
                "name": "Priya Verma",
                "email": "priya@example.com",
                "username": "priya.verma",
                "password_hash": make_password("StrongPass123"),
                "role": "student",
                "accountType": "hustler",
                "studentType": "independent",
                "status": "approved",
                "approvalStatus": "approved",
                "is_active": True,
                "twoFactorEnabled": False,
            }
        }
        self.challenges_store = {}
        self.colleges_store = {}

        access_token = jwt.encode(
            {"sub": str(self.student_id), "role": "student", "type": "access"},
            settings.SECRET_KEY,
            algorithm="HS256",
        )
        self.client.credentials(HTTP_AUTHORIZATION=f"Bearer {access_token}")

    def _collections(self, name):
        users_store = self.users_store
        challenges_store = self.challenges_store

        class FakeUsers:
            def find_one(self, query):
                for doc in users_store.values():
                    if "_id" in query:
                        target_id = query["_id"]
                        if isinstance(target_id, dict) and "$ne" in target_id:
                            if doc["_id"] == target_id["$ne"]:
                                continue
                        elif str(doc["_id"]) != str(target_id):
                            continue
                    if "$or" in query:
                        if not any(
                            doc.get(k) == v
                            for clause in query["$or"]
                            for k, v in clause.items()
                        ):
                            continue
                    if "email" in query and doc.get("email") != query["email"]:
                        continue
                    return dict(doc)
                return None

            def update_one(self, query, update):
                doc = users_store.get(query.get("_id"))
                if not doc:
                    return SimpleNamespace(matched_count=0, modified_count=0)
                if "$set" in update:
                    doc.update(update["$set"])
                if "$unset" in update:
                    for key in update["$unset"]:
                        doc.pop(key, None)
                return SimpleNamespace(matched_count=1, modified_count=1)

        class FakeChallenges:
            def create_index(self, *args, **kwargs):
                return "idx"

            def insert_one(self, doc):
                oid = ObjectId()
                stored = {**doc, "_id": oid}
                challenges_store[stored["token_hash"]] = stored
                return SimpleNamespace(inserted_id=oid)

            def find_one(self, query):
                if "token_hash" in query:
                    doc = challenges_store.get(query["token_hash"])
                    return dict(doc) if doc is not None else None
                return None

            def update_one(self, query, update):
                doc = None
                for candidate in challenges_store.values():
                    if "_id" in query and candidate["_id"] == query["_id"]:
                        doc = candidate
                        break
                if doc is None:
                    return SimpleNamespace(matched_count=0, modified_count=0)
                if "attempts" in query and "$lt" in query["attempts"]:
                    if doc.get("attempts", 0) >= query["attempts"]["$lt"]:
                        return SimpleNamespace(matched_count=0, modified_count=0)
                if "$set" in update:
                    doc.update(update["$set"])
                if "$inc" in update:
                    for key, delta in update["$inc"].items():
                        doc[key] = doc.get(key, 0) + delta
                return SimpleNamespace(matched_count=1, modified_count=1)

            def find_one_and_update(self, query, update, **kwargs):
                for candidate in challenges_store.values():
                    if "_id" in query and candidate["_id"] != query["_id"]:
                        continue
                    if "code_hash" in query and candidate.get("code_hash") != query["code_hash"]:
                        continue
                    if "consumed" in query and candidate.get("consumed") != query["consumed"]:
                        continue
                    if "attempts" in query and candidate.get("attempts", 0) >= query["attempts"]["$lt"]:
                        return None
                    if "expires_at" in query and candidate["expires_at"] <= query["expires_at"]["$gt"]:
                        return None
                    if "$set" in update:
                        candidate.update(update["$set"])
                    return dict(candidate)
                return None

            def delete_one(self, query):
                token_hash = query.get("token_hash")
                if token_hash in challenges_store:
                    del challenges_store[token_hash]
                    return SimpleNamespace(deleted_count=1)
                return SimpleNamespace(deleted_count=0)

        if name == "users":
            return FakeUsers()
        if name == "two_factor_challenges":
            return FakeChallenges()
        return MagicMock()

    def _patch_collections(self):
        return (
            patch("authentication.jwt.collection", side_effect=self._collections),
            patch("authentication.services.collection", side_effect=self._collections),
            patch("authentication.two_factor.collection", side_effect=self._collections),
            patch("student_api.settings_views.collection", side_effect=self._collections),
        )

    def test_settings_endpoint_returns_and_persists_two_factor_enable_disable_flow(self):
        from django.core import mail

        mail.outbox.clear()
        p1, p2, p3, p4 = self._patch_collections()
        with p1, p2, p3, p4:
            initial = self.client.get("/api/settings/")
            self.assertEqual(initial.status_code, 200)
            self.assertEqual(initial.json()["account"]["twoFactorEnabled"], False)

            challenge_res = self.client.post(
                "/api/settings/two-factor/challenge",
                {"action": "enable"},
                format="json",
            )
            self.assertEqual(challenge_res.status_code, 200)
            challenge_token = challenge_res.json()["challengeToken"]
            self.assertEqual(len(mail.outbox), 1)
            code_match = re.search(r"\b(\d{6})\b", mail.outbox[0].body)
            self.assertIsNotNone(code_match)
            otp_code = code_match.group(1)

            wrong_res = self.client.post(
                "/api/settings/two-factor/verify",
                {"challengeToken": challenge_token, "code": "000000" if otp_code != "000000" else "111111"},
                format="json",
            )
            self.assertEqual(wrong_res.status_code, 400)
            self.assertFalse(self.users_store[self.student_id]["twoFactorEnabled"])

            verify_res = self.client.post(
                "/api/settings/two-factor/verify",
                {"challengeToken": challenge_token, "code": otp_code},
                format="json",
            )
            self.assertEqual(verify_res.status_code, 200)
            self.assertTrue(verify_res.json()["account"]["twoFactorEnabled"])
            self.assertIsNotNone(verify_res.json()["account"]["twoFactorEnabledAt"])

            # Verify persistence on page refresh.
            refreshed = self.client.get("/api/settings/")
            self.assertEqual(refreshed.status_code, 200)
            self.assertTrue(refreshed.json()["account"]["twoFactorEnabled"])

            # Disable 2FA via OTP verification.
            disable_res = self.client.post(
                "/api/settings/two-factor/challenge",
                {"action": "disable"},
                format="json",
            )
            self.assertEqual(disable_res.status_code, 200)
            disable_token = disable_res.json()["challengeToken"]
            disable_code = re.search(r"\b(\d{6})\b", mail.outbox[-1].body).group(1)
            disable_verify = self.client.post(
                "/api/settings/two-factor/verify",
                {"challengeToken": disable_token, "code": disable_code},
                format="json",
            )
            self.assertEqual(disable_verify.status_code, 200)
            self.assertFalse(disable_verify.json()["account"]["twoFactorEnabled"])

    def test_login_requires_six_digit_otp_when_two_factor_enabled(self):
        from django.core import mail

        mail.outbox.clear()
        self.users_store[self.student_id]["twoFactorEnabled"] = True
        self.users_store[self.student_id]["twoFactorEnabledAt"] = datetime.now(timezone.utc)
        anon_client = APIClient()

        p1, p2, p3, p4 = self._patch_collections()
        with p1, p2, p3, p4:
            login_res = anon_client.post(
                "/api/auth/login/",
                {"identifier": "priya@example.com", "password": "StrongPass123", "role": "student"},
                format="json",
            )
            self.assertEqual(login_res.status_code, 200)
            body = login_res.json()
            self.assertTrue(body["requiresTwoFactor"])
            self.assertNotIn("token", body)
            self.assertIn("challengeToken", body)
            self.assertEqual(len(mail.outbox), 1)
            otp_code = re.search(r"\b(\d{6})\b", mail.outbox[0].body).group(1)

            bad_otp = anon_client.post(
                "/api/auth/two-factor/verify",
                {"challengeToken": body["challengeToken"], "code": "999999" if otp_code != "999999" else "888888"},
                format="json",
            )
            self.assertEqual(bad_otp.status_code, 400)

            good_otp = anon_client.post(
                "/api/auth/two-factor/verify",
                {"challengeToken": body["challengeToken"], "code": otp_code},
                format="json",
            )
            self.assertEqual(good_otp.status_code, 200)
            self.assertIn("token", good_otp.json())
            self.assertIn("refresh", good_otp.json())
            self.assertTrue(good_otp.json()["user"]["twoFactorEnabled"])

            # Reusing an already consumed challenge fails cleanly.
            replay = anon_client.post(
                "/api/auth/two-factor/verify",
                {"challengeToken": body["challengeToken"], "code": otp_code},
                format="json",
            )
            self.assertEqual(replay.status_code, 410)

    def test_expired_and_smtp_failed_two_factor_challenges_are_handled_gracefully(self):
        from django.core import mail

        mail.outbox.clear()
        p1, p2, p3, p4 = self._patch_collections()
        with p1, p2, p3, p4:
            # Expired OTP fails cleanly.
            challenge_res = self.client.post(
                "/api/settings/two-factor/challenge",
                {"action": "enable"},
                format="json",
            )
            self.assertEqual(challenge_res.status_code, 200)
            token = challenge_res.json()["challengeToken"]
            code = re.search(r"\b(\d{6})\b", mail.outbox[0].body).group(1)
            stored = next(iter(self.challenges_store.values()))
            stored["expires_at"] = datetime.now(timezone.utc) - timedelta(seconds=1)

            expired_res = self.client.post(
                "/api/settings/two-factor/verify",
                {"challengeToken": token, "code": code},
                format="json",
            )
            self.assertEqual(expired_res.status_code, 410)

            # SMTP failure cleans up the challenge and returns 502.
            self.challenges_store.clear()
            with patch(
                "authentication.two_factor.EmailMultiAlternatives.send",
                side_effect=smtplib.SMTPException("SMTP down"),
            ):
                failed_send = self.client.post(
                    "/api/settings/two-factor/challenge",
                    {"action": "enable"},
                    format="json",
                )
            self.assertEqual(failed_send.status_code, 502)
            self.assertEqual(len(self.challenges_store), 0)

    def test_google_login_also_enforces_two_factor_when_enabled(self):
        from django.core import mail

        mail.outbox.clear()
        self.users_store[self.student_id]["twoFactorEnabled"] = True
        anon_client = APIClient()

        p1, p2, p3, p4 = self._patch_collections()
        with (
            p1,
            p2,
            p3,
            p4,
            patch(
                "authentication.views.authenticate_google_authorization_code",
                return_value={"email": "priya@example.com", "name": "Priya Verma"},
            ),
        ):
            google_res = anon_client.post(
                "/api/auth/google",
                {"code": "auth-code", "role": "student"},
                format="json",
                HTTP_X_REQUESTED_WITH="XmlHttpRequest",
                HTTP_ORIGIN="http://localhost:5173",
            )
            self.assertEqual(google_res.status_code, 200)
            self.assertTrue(google_res.json()["requiresTwoFactor"])
            self.assertNotIn("token", google_res.json())
            otp_code = re.search(r"\b(\d{6})\b", mail.outbox[0].body).group(1)

            verify_res = anon_client.post(
                "/api/auth/two-factor/verify",
                {"challengeToken": google_res.json()["challengeToken"], "code": otp_code},
                format="json",
            )
            self.assertEqual(verify_res.status_code, 200)
            self.assertIn("token", verify_res.json())
            self.assertEqual(verify_res.json()["user"]["email"], "priya@example.com")
