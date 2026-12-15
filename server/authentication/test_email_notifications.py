from unittest.mock import MagicMock, patch

from django.conf import settings
from django.template.loader import render_to_string
from django.test import SimpleTestCase, override_settings
from pymongo.errors import DuplicateKeyError

from authentication.email_notifications import _send_once
from authentication.services import (
    EmailVerificationConfigurationError,
    _validate_email_configuration,
)


class EmailNotificationTests(SimpleTestCase):
    def test_sending_a_notification_records_success(self):
        events = MagicMock()
        with patch("authentication.email_notifications._validate_email_configuration"), patch(
            "authentication.email_notifications.collection", return_value=events
        ), patch(
            "authentication.email_notifications.EmailMultiAlternatives"
        ) as email_class, patch(
            "authentication.email_notifications.render_to_string",
            return_value="<p>Notification</p>",
        ):
            email_class.return_value.send.return_value = 1
            result = _send_once(
                event_key="account-approved:student-1",
                recipient="student@example.com",
                subject="Approved",
                template="unused.html",
                context={},
                text_body="Approved",
            )

        self.assertEqual(result, {"status": "sent", "sent": True})
        events.insert_one.assert_called_once()
        self.assertEqual(events.update_one.call_args.args[1]["$set"]["status"], "sent")
        email_class.return_value.send.assert_called_once_with(fail_silently=False)
        self.assertEqual(
            email_class.call_args.kwargs["from_email"],
            settings.DEFAULT_FROM_EMAIL,
        )
        self.assertEqual(
            email_class.call_args.kwargs["reply_to"],
            [settings.SUPPORT_EMAIL],
        )

    def test_previously_sent_event_does_not_send_a_duplicate(self):
        events = MagicMock()
        events.insert_one.side_effect = DuplicateKeyError("duplicate")
        events.find_one.return_value = {"status": "sent"}
        with patch("authentication.email_notifications._validate_email_configuration"), patch(
            "authentication.email_notifications.collection", return_value=events
        ), patch(
            "authentication.email_notifications.EmailMultiAlternatives"
        ) as email_class:
            result = _send_once(
                event_key="course-completed:student-1:course-1",
                recipient="student@example.com",
                subject="Completed",
                template="unused.html",
                context={},
                text_body="Completed",
            )

        self.assertEqual(
            result,
            {"status": "sent", "sent": True, "alreadyProcessed": True},
        )
        email_class.assert_not_called()

    def test_previously_failed_event_can_be_retried(self):
        events = MagicMock()
        events.insert_one.side_effect = DuplicateKeyError("duplicate")
        events.find_one.return_value = {"status": "failed"}
        events.update_one.return_value.matched_count = 1
        with patch("authentication.email_notifications._validate_email_configuration"), patch(
            "authentication.email_notifications.collection", return_value=events
        ), patch(
            "authentication.email_notifications.EmailMultiAlternatives"
        ) as email_class, patch(
            "authentication.email_notifications.render_to_string",
            return_value="<p>Notification</p>",
        ):
            email_class.return_value.send.return_value = 1
            result = _send_once(
                event_key="account-approved:student-2",
                recipient="student@example.com",
                subject="Approved",
                template="unused.html",
                context={},
                text_body="Approved",
            )

        self.assertEqual(result, {"status": "sent", "sent": True})
        self.assertEqual(events.update_one.call_count, 2)
        self.assertEqual(
            events.update_one.call_args_list[0].args[0]["status"],
            "failed",
        )
        self.assertEqual(
            events.update_one.call_args_list[0].args[1]["$set"]["status"],
            "sending",
        )
        email_class.return_value.send.assert_called_once_with(fail_silently=False)

    def test_all_notification_templates_render_with_their_expected_fields(self):
        base = {
            "logo_url": "https://example.com/logo.png",
            "login_url": "https://example.com/",
            "student_name": "A Student",
            "course_name": "A Course",
            "assignment_name": "An Assignment",
            "marks": 80,
            "feedback": "Good work",
            "completion_date": "December 8, 2026",
            "certificate_available": True,
            "certificate_url": "https://example.com/student/certificates",
            "verification_code": "123456",
        }
        cases = {
            "account_approved.html": "Your account is approved",
            "course_completed.html": "A Course",
            "assignment_approved.html": "Assignment approved",
            "assignment_rejected.html": "Assignment review update",
            "email_verification.html": "Verify Your Email Address",
        }
        for filename, expected in cases.items():
            with self.subTest(template=filename):
                rendered = render_to_string(
                    f"authentication/emails/{filename}",
                    base,
                )
                self.assertIn(expected, rendered)
                self.assertIn(base["logo_url"], rendered)

    def test_verification_template_escapes_dynamic_values_without_action_links(self):
        rendered = render_to_string(
            "authentication/emails/email_verification.html",
            {
                "logo_url": "https://example.com/logo.png?theme=teal&size=large",
                "verification_code": "123456",
            },
        )

        self.assertIn("theme=teal&amp;size=large", rendered)
        self.assertIn("123456", rendered)
        self.assertIn("10 minutes", rendered)
        self.assertNotIn("<a ", rendered)
        self.assertIn("If you did not create an AIHustle account", rendered)

    @override_settings(
        EMAIL_HOST="",
        DEFAULT_FROM_EMAIL="",
        EMAIL_HOST_USER="",
        EMAIL_HOST_PASSWORD="",
        EMAIL_PORT=587,
        EMAIL_USE_TLS=True,
        EMAIL_USE_SSL=False,
    )
    def test_missing_email_configuration_lists_environment_variables(self):
        with self.assertRaises(EmailVerificationConfigurationError) as error:
            _validate_email_configuration()

        self.assertIn("EMAIL_HOST", str(error.exception))
        self.assertIn("DEFAULT_FROM_EMAIL", str(error.exception))
