import hashlib
import logging
import smtplib
from datetime import datetime, timezone

from bson import ObjectId
from django.conf import settings
from django.core.mail import BadHeaderError, EmailMultiAlternatives
from django.template.loader import render_to_string
from pymongo.errors import DuplicateKeyError, PyMongoError

from authentication.services import (
    EmailVerificationConfigurationError,
    _validate_email_configuration,
)
from core.mongodb import collection


logger = logging.getLogger("email_notification")


class EmailNotificationDeliveryError(Exception):
    pass


def _send_once(*, event_key, recipient, subject, template, context, text_body):
    try:
        _validate_email_configuration()
    except EmailVerificationConfigurationError as exc:
        logger.error(
            "Email notification is not configured: %s",
            str(exc),
            extra={"event_key": event_key},
        )
        raise
    recipient = str(recipient or "").strip()
    if not recipient:
        logger.error(
            "Email notification was not sent because the recipient address is missing.",
            extra={"event_key": event_key},
        )
        return {"status": "not_sent", "sent": False}

    identity = hashlib.sha256(event_key.encode("utf-8")).digest()[:12]
    event_id = ObjectId(identity)
    now = datetime.now(timezone.utc)
    events = collection("email_notification_events")
    try:
        events.insert_one({
            "_id": event_id,
            "eventKey": event_key,
            "status": "sending",
            "createdAt": now,
            "updatedAt": now,
        })
    except DuplicateKeyError:
        existing = events.find_one({"_id": event_id}) or {}
        if existing.get("status") == "failed":
            claim = events.update_one(
                {"_id": event_id, "status": "failed"},
                {"$set": {"status": "sending", "updatedAt": now}},
            )
            if claim.matched_count != 1:
                existing = events.find_one({"_id": event_id}) or {}
                return {
                    "status": existing.get("status", "sending"),
                    "sent": existing.get("status") == "sent",
                    "alreadyProcessed": True,
                }
        else:
            return {
                "status": existing.get("status", "sending"),
                "sent": existing.get("status") == "sent",
                "alreadyProcessed": True,
            }

    try:
        message = EmailMultiAlternatives(
            subject=subject,
            body=text_body,
            from_email=settings.DEFAULT_FROM_EMAIL,
            to=[recipient],
            reply_to=[settings.SUPPORT_EMAIL],
            headers={
                "Precedence": "transaction",
                "X-Auto-Response-Suppress": "All",
            },
        )
        message.attach_alternative(render_to_string(template, context), "text/html")
        sent_count = message.send(fail_silently=False)
        if sent_count != 1:
            raise EmailNotificationDeliveryError(
                "The SMTP backend did not confirm accepting the notification."
            )
    except (OSError, smtplib.SMTPException, BadHeaderError) as exc:
        events.update_one(
            {"_id": event_id},
            {"$set": {"status": "failed", "updatedAt": datetime.now(timezone.utc)}},
        )
        logger.error(
            "Email notification delivery failed (error type %s).",
            type(exc).__name__,
            extra={"event_key": event_key},
        )
        raise EmailNotificationDeliveryError(
            "The SMTP provider did not accept the notification."
        ) from exc
    except EmailNotificationDeliveryError:
        events.update_one(
            {"_id": event_id},
            {"$set": {"status": "failed", "updatedAt": datetime.now(timezone.utc)}},
        )
        raise

    try:
        events.update_one(
            {"_id": event_id},
            {
                "$set": {
                    "status": "sent",
                    "sentAt": datetime.now(timezone.utc),
                    "updatedAt": datetime.now(timezone.utc),
                }
            },
        )
    except PyMongoError as exc:
        logger.error(
            "SMTP accepted an email notification, but its delivery record could not be updated (error type %s).",
            type(exc).__name__,
            extra={"event_key": event_key},
        )
        return {"status": "sent_unrecorded", "sent": True}
    logger.info(
        "Email notification accepted by SMTP.",
        extra={"event_key": event_key},
    )
    return {"status": "sent", "sent": True}


def _base_context():
    return {
        "logo_url": settings.AIHUSTLE_LOGO_URL,
        "login_url": settings.FRONTEND_LOGIN_URL,
    }


def send_account_approved_email(*, student, event_key):
    name = student.get("fullName") or student.get("name") or "Student"
    return _send_once(
        event_key=event_key,
        recipient=student.get("email"),
        subject="Your AIHustle LMS account is approved",
        template="authentication/emails/account_approved.html",
        context={**_base_context(), "student_name": name},
        text_body=(
            f"Hello {name}, your AIHustle LMS account has been approved. "
            f"You can now log in: {settings.FRONTEND_LOGIN_URL}"
        ),
    )


def send_course_completed_email(
    *,
    student,
    course_name,
    completed_at,
    certificate_available,
    certificate_url,
    event_key,
):
    name = _student_name(student)
    date_text = (
        completed_at.strftime("%B %d, %Y").replace(" 0", " ")
        if isinstance(completed_at, datetime)
        else "Today"
    )
    context = {
        **_base_context(),
        "student_name": name,
        "course_name": course_name,
        "completion_date": date_text,
        "certificate_available": certificate_available,
        "certificate_url": certificate_url,
    }
    certificate_text = (
        f"Your certificate is available: {certificate_url}"
        if certificate_available and certificate_url
        else "Certificate availability will be shown in your LMS account."
    )
    return _send_once(
        event_key=event_key,
        recipient=_student_email(student),
        subject=f"Course completed: {course_name}",
        template="authentication/emails/course_completed.html",
        context=context,
        text_body=(
            f"Hello {name}, congratulations on completing {course_name} "
            f"on {date_text}. {certificate_text} Log in: {settings.FRONTEND_LOGIN_URL}"
        ),
    )


def send_assignment_review_email(
    *,
    student,
    course_name,
    assignment_name,
    decision,
    marks,
    feedback,
    event_key,
):
    name = _student_name(student)
    approved = decision == "approved"
    template = (
        "authentication/emails/assignment_approved.html"
        if approved
        else "authentication/emails/assignment_rejected.html"
    )
    subject_state = "approved" if approved else "needs revision"
    return _send_once(
        event_key=event_key,
        recipient=_student_email(student),
        subject=f"Assignment {subject_state}: {assignment_name}",
        template=template,
        context={
            **_base_context(),
            "student_name": name,
            "course_name": course_name,
            "assignment_name": assignment_name,
            "marks": marks,
            "feedback": feedback or "No additional feedback was provided.",
        },
        text_body=(
            f"Hello {name}, your assignment {assignment_name} for {course_name} "
            f"was {subject_state}. Marks: {marks}. "
            f"Feedback: {feedback or 'No additional feedback was provided.'} "
            f"Log in: {settings.FRONTEND_LOGIN_URL}"
        ),
    )


def _student_name(student):
    if isinstance(student, dict):
        return student.get("fullName") or student.get("full_name") or student.get("name") or "Student"
    return getattr(student, "name", None) or "Student"


def _student_email(student):
    return student.get("email") if isinstance(student, dict) else getattr(student, "email", "")
