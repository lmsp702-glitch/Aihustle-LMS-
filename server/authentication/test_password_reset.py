import hashlib
from unittest.mock import MagicMock, patch

from django.contrib.auth.hashers import check_password
from django.test import SimpleTestCase, override_settings
from rest_framework.test import APIClient

from authentication.services import (
    PasswordResetTokenError,
    is_password_reset_token_valid,
    request_password_reset,
    reset_password_with_token,
)


@override_settings(
    EMAIL_HOST="smtp.example.com",
    EMAIL_PORT=465,
    EMAIL_USE_SSL=True,
    EMAIL_USE_TLS=False,
    EMAIL_HOST_USER="sender@example.com",
    EMAIL_HOST_PASSWORD="app-password",
    DEFAULT_FROM_EMAIL="AIHustle <sender@example.com>",
    EMAIL_FROM_NAME="AIHustle",
    SUPPORT_EMAIL="support@example.com",
    FRONTEND_URL="https://aihustle.example",
    AIHUSTLE_LOGO_URL="",
)
class PasswordResetServiceTests(SimpleTestCase):
    @patch("authentication.services.EmailMultiAlternatives")
    @patch("authentication.services.secrets.token_urlsafe", return_value="raw-reset-token")
    @patch("authentication.services.collection")
    def test_request_saves_only_token_hash_and_emails_reset_link(
        self, collection, token_url, email_class
    ):
        users, reset_tokens = collection.side_effect = (MagicMock(), MagicMock())
        users.find_one.return_value = {"email": "learner@example.com"}
        reset_tokens.find_one.return_value = None
        email_class.return_value.send.return_value = 1

        request_password_reset("Learner@Example.com")

        collection.assert_any_call("users")
        collection.assert_any_call("password_reset_tokens")
        token_data = reset_tokens.update_one.call_args.args[1]["$set"]
        self.assertEqual(
            token_data["token_hash"],
            hashlib.sha256(token_url.return_value.encode("utf-8")).hexdigest(),
        )
        self.assertNotIn("raw-reset-token", str(token_data))
        email_kwargs = email_class.call_args.kwargs
        self.assertEqual(email_kwargs["to"], ["learner@example.com"])
        self.assertIn(
            "https://aihustle.example/reset-password?token=raw-reset-token",
            email_kwargs["body"],
        )
        email_class.return_value.send.assert_called_once_with(fail_silently=False)

    @patch("authentication.services.EmailMultiAlternatives")
    @patch("authentication.services.collection")
    def test_unknown_email_does_not_create_token_or_send_mail(self, collection, email_class):
        users = collection.return_value
        users.find_one.return_value = None

        request_password_reset("missing@example.com")

        collection.assert_called_once_with("users")
        email_class.assert_not_called()

    @patch("authentication.services.collection")
    def test_token_validation_requires_unexpired_unused_token(self, collection):
        reset_tokens = collection.return_value
        reset_tokens.find_one.return_value = {"email": "learner@example.com"}

        self.assertTrue(is_password_reset_token_valid("raw-token"))
        query = reset_tokens.find_one.call_args.args[0]
        self.assertIn("$gt", query["expires_at"])
        self.assertEqual(query["used_at"], {"$exists": False})

    @patch("authentication.services.collection")
    def test_reset_hashes_new_password_and_rejects_reused_token(self, collection):
        reset_tokens, users = collection.side_effect = (MagicMock(), MagicMock())
        reset_tokens.find_one_and_update.return_value = {"email": "learner@example.com"}
        users.update_one.return_value.matched_count = 1
        collection.side_effect = [reset_tokens, users, reset_tokens]

        reset_password_with_token("raw-token", "new-secure-password")

        update = users.update_one.call_args.args[1]["$set"]
        self.assertTrue(check_password("new-secure-password", update["password_hash"]))
        self.assertNotEqual(update["password_hash"], "new-secure-password")

        reset_tokens.find_one_and_update.return_value = None
        with self.assertRaises(PasswordResetTokenError):
            reset_password_with_token("raw-token", "another-secure-password")


class PasswordResetRouteTests(SimpleTestCase):
    def setUp(self):
        self.client = APIClient()

    @patch("authentication.views.request_password_reset")
    def test_forgot_password_route_returns_generic_success(self, request_reset):
        response = self.client.post(
            "/api/auth/forgot-password",
            {"email": "Learner@Example.com"},
            format="json",
        )

        self.assertEqual(response.status_code, 200)
        self.assertIn("If an account with that email address exists", response.json()["message"])
        request_reset.assert_called_once_with("learner@example.com")

    @patch("authentication.views.is_password_reset_token_valid", return_value=True)
    def test_reset_password_validation_route(self, validate_token):
        response = self.client.get(
            "/api/auth/reset-password/validate?token=raw-token"
        )

        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()["valid"])
        validate_token.assert_called_once_with("raw-token")

    @patch("authentication.views.reset_password_with_token")
    def test_reset_password_route(self, reset_password):
        response = self.client.post(
            "/api/auth/reset-password",
            {
                "token": "raw-token",
                "password": "new-secure-password",
                "confirmPassword": "new-secure-password",
            },
            format="json",
        )

        self.assertEqual(response.status_code, 200)
        reset_password.assert_called_once_with("raw-token", "new-secure-password")
