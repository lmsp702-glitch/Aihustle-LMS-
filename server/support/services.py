import base64
import binascii
from datetime import datetime, timezone
import logging
from pathlib import Path
import re
import secrets
import smtplib

from bson import Binary, ObjectId
from bson.errors import InvalidId
from django.conf import settings
from django.core.mail import BadHeaderError, EmailMultiAlternatives
from django.template.loader import render_to_string

from core.mongodb import collection


logger = logging.getLogger(__name__)

TICKET_STATUSES = (
    "Open",
    "In Progress",
    "Waiting for User",
    "Resolved",
    "Closed",
)
TICKET_CATEGORIES = (
    "Account and Login",
    "Course and Enrollment",
    "Assignments and Results",
    "Payments and Purchases",
    "Technical Issue",
    "Other",
)
TICKET_PRIORITIES = ("Low", "Medium", "High")
COMPLAINT_STATUSES = ("Unsolved", "Solved", "Open", "In Progress", "Resolved")
EMAIL_SUPPORT_STATUSES = ("Unsolved", "Solved")
MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024
ALLOWED_ATTACHMENT_TYPES = {
    "image/png",
    "image/jpeg",
    "image/webp",
    "application/pdf",
}


class SupportValidationError(ValueError):
    def __init__(self, message, status_code=400):
        self.status_code = status_code
        super().__init__(message)


class SupportEmailError(Exception):
    pass


def parse_object_id(value):
    try:
        return ObjectId(str(value))
    except (InvalidId, TypeError):
        return None


def id_candidates(value):
    values = []
    if value is not None:
        text = str(value)
        values.append(text)
        oid = parse_object_id(text)
        if oid is not None:
            values.insert(0, oid)
    return values


def is_valid_text(value, min_length, max_length):
    return (
        isinstance(value, str)
        and min_length <= len(value.strip()) <= max_length
    )


def is_valid_email_support_subject(value):
    return (
        is_valid_text(value, 3, 160)
        and not re.search(r"[\r\n\x00-\x1f\x7f]", value)
    )


def serialize_value(value):
    if isinstance(value, ObjectId):
        return str(value)
    if isinstance(value, datetime):
        if value.tzinfo is None:
            value = value.replace(tzinfo=timezone.utc)
        return value.isoformat()
    if isinstance(value, dict):
        return {key: serialize_value(item) for key, item in value.items()}
    if isinstance(value, list):
        return [serialize_value(item) for item in value]
    return value


def serialize_ticket(ticket, requester=None):
    result = serialize_value(dict(ticket))
    if "_id" in result:
        result.setdefault("id", result["_id"])
    attachment = result.get("attachment")
    if isinstance(attachment, dict):
        attachment.pop("data", None)
        result["attachment"] = {
            "id": str(attachment.get("id", "")),
            "fileName": attachment.get("fileName", "attachment"),
            "contentType": attachment.get("contentType", "application/octet-stream"),
            "size": attachment.get("size", 0),
        }
    if requester is not None:
        result["requester"] = requester
    return result


def serialize_complaint(complaint, student=None):
    result = serialize_value(dict(complaint))
    if "_id" in result:
        result.setdefault("id", result["_id"])
    user_id = str(result.get("userId", ""))
    student_record = student or {}
    college_id = result.get("collegeId") or student_record.get("collegeId") or student_record.get("college_id")
    result["requester"] = {
        "id": user_id,
        "studentId": result.get("studentId") or student_record.get("studentId") or student_record.get("student_id") or user_id,
        "fullName": result.get("studentName") or student_record.get("fullName") or student_record.get("full_name") or student_record.get("name") or "Student",
        "email": result.get("studentEmail") or student_record.get("email") or "Email unavailable",
        "collegeId": str(college_id) if college_id else None,
    }
    return result


def find_user_profile(user_id):
    users = collection("users")
    doc = users.find_one({"_id": {"$in": id_candidates(user_id)}})
    if doc is None:
        return None
    college_id = doc.get("collegeId") or doc.get("college_id")
    student_type = doc.get("studentType") or doc.get("student_type")
    if student_type not in {"college", "independent"}:
        student_type = "college" if college_id else "independent"
    return {
        "id": str(doc["_id"]),
        "fullName": (doc.get("fullName") or doc.get("full_name") or doc.get("name") or "").strip(),
        "email": (doc.get("email") or "").strip().lower(),
        "studentType": student_type,
        "studentId": (doc.get("studentId") or doc.get("student_id") or "").strip(),
        "collegeId": str(college_id) if college_id else "",
        "userCollection": "clg_students" if student_type == "college" else "students",
    }


def load_users_by_ids(user_ids):
    candidates = []
    for raw_id in user_ids:
        candidates.extend(id_candidates(raw_id))
    if not candidates:
        return {}
    users = collection("users").find(
        {"_id": {"$in": candidates}},
        {"name": 1, "fullName": 1, "full_name": 1, "email": 1, "studentId": 1, "student_id": 1, "collegeId": 1, "college_id": 1},
    )
    return {str(user["_id"]): user for user in users}


def attach_ticket_requesters(tickets):
    users_by_id = load_users_by_ids([ticket.get("userId") for ticket in tickets])
    serialized = []
    for ticket in tickets:
        user_id = str(ticket.get("userId", ""))
        user = users_by_id.get(user_id)
        requester = (
            {
                "id": user_id,
                "studentId": user.get("studentId") or user.get("student_id") or user_id,
                "fullName": user.get("fullName") or user.get("full_name") or user.get("name") or "Student",
                "email": user.get("email") or "Email unavailable",
            }
            if user
            else None
        )
        serialized.append(serialize_ticket(ticket, requester=requester))
    return serialized


def attach_complaint_requesters(complaints):
    users_by_id = load_users_by_ids([item.get("userId") for item in complaints])
    return [
        serialize_complaint(item, student=users_by_id.get(str(item.get("userId", ""))))
        for item in complaints
    ]


def get_ticket_scope(user):
    role = getattr(user, "role", None)
    if role == "student":
        return {"userId": {"$in": id_candidates(user.id)}}
    if role == "main_admin":
        return {}
    if role == "college_admin":
        college_id = getattr(user, "college_id", None)
        if college_id:
            return {"collegeId": {"$in": id_candidates(college_id)}}
    return None


def _base36(number):
    alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
    if number <= 0:
        return "0"
    chars = []
    while number:
        number, rem = divmod(number, 36)
        chars.append(alphabet[rem])
    return "".join(reversed(chars))


def generate_ticket_id():
    ts = _base36(int(datetime.now(timezone.utc).timestamp() * 1000))
    return f"LMS-{ts}-{secrets.token_hex(4).upper()}"


def generate_complaint_id():
    ts = _base36(int(datetime.now(timezone.utc).timestamp() * 1000))
    return f"CMP-{ts}-{secrets.token_hex(4).upper()}"


def clean_filename(filename):
    base = Path(str(filename or "attachment")).name
    cleaned = re.sub(r"[^\w.-]", "_", base)[:120]
    return cleaned or "attachment"


def decode_attachment(attachment_input):
    if attachment_input is None:
        return None
    if not isinstance(attachment_input, dict):
        raise SupportValidationError(
            "Choose a valid PNG, JPEG, WebP, or PDF attachment up to 5 MB."
        )
    file_name = attachment_input.get("fileName")
    content_type = attachment_input.get("contentType")
    encoded_data = attachment_input.get("data")
    if (
        not isinstance(file_name, str)
        or not isinstance(content_type, str)
        or not isinstance(encoded_data, str)
        or content_type not in ALLOWED_ATTACHMENT_TYPES
        or not encoded_data
        or len(encoded_data) > (MAX_ATTACHMENT_BYTES // 3 + 1) * 4 + 8
    ):
        raise SupportValidationError(
            "Choose a valid PNG, JPEG, WebP, or PDF attachment up to 5 MB."
        )
    try:
        raw = base64.b64decode(encoded_data, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise SupportValidationError(
            "Choose a valid PNG, JPEG, WebP, or PDF attachment up to 5 MB."
        ) from exc
    if not raw or len(raw) > MAX_ATTACHMENT_BYTES:
        raise SupportValidationError("Attachments must be 5 MB or smaller.")

    signatures = {
        "image/png": raw.startswith(b"\x89PNG\r\n\x1a\n"),
        "image/jpeg": len(raw) >= 3 and raw[:3] == b"\xff\xd8\xff",
        "image/webp": len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WEBP",
        "application/pdf": raw.startswith(b"%PDF-"),
    }
    if not signatures.get(content_type):
        raise SupportValidationError(
            "The attachment content does not match its file type."
        )
    return {
        "id": ObjectId(),
        "fileName": clean_filename(file_name),
        "contentType": content_type,
        "size": len(raw),
        "data": Binary(raw),
    }


def _validate_support_email_config(recipient):
    if (
        not getattr(settings, "EMAIL_HOST", "")
        or not getattr(settings, "DEFAULT_FROM_EMAIL", "")
        or not recipient
    ):
        raise SupportEmailError("Email support is not configured on the server.")
    if getattr(settings, "EMAIL_USE_TLS", False) and getattr(settings, "EMAIL_USE_SSL", False):
        raise SupportEmailError("Email server TLS settings are inconsistent.")
    email_host = settings.EMAIL_HOST.strip().lower()
    has_user = bool(getattr(settings, "EMAIL_HOST_USER", "").strip())
    has_password = bool(getattr(settings, "EMAIL_HOST_PASSWORD", ""))
    if has_user != has_password or (
        email_host in {"smtp.gmail.com", "smtp.googlemail.com"}
        and not (has_user and has_password)
    ):
        raise SupportEmailError("Email support credentials are not configured on the server.")


def _send_email_message(*, to_email, subject, body, reply_to=None):
    _validate_support_email_config(to_email)
    message = EmailMultiAlternatives(
        subject=subject,
        body=body,
        from_email=settings.DEFAULT_FROM_EMAIL,
        to=[to_email],
        reply_to=[reply_to or settings.SUPPORT_EMAIL],
    )
    message.attach_alternative(
        render_to_string(
            "authentication/emails/support_message.html",
            {"body": body, "logo_url": settings.AIHUSTLE_LOGO_URL},
        ),
        "text/html",
    )
    try:
        sent_count = message.send(fail_silently=False)
    except (OSError, smtplib.SMTPException, BadHeaderError) as exc:
        raise SupportEmailError("The email could not be delivered.") from exc
    if sent_count != 1:
        raise SupportEmailError("The email could not be delivered.")


def configured_support_email():
    return (
        getattr(settings, "SUPPORT_EMAIL", "")
        or getattr(settings, "DEFAULT_FROM_EMAIL", "")
        or ""
    ).strip()


def send_email_support_message(*, student_email, full_name, subject, message, complaint_id=""):
    support_email = configured_support_email()
    body = "\n".join(
        [
            "A student submitted an Email Support request.",
            "",
            *([f"Request ID: {complaint_id}"] if complaint_id else []),
            f"Student: {full_name}",
            f"Email: {student_email}",
            f"Subject: {subject}",
            "",
            "Message:",
            message,
        ]
    )
    _send_email_message(
        to_email=support_email,
        subject=f"AIHustle LMS Email Support: {subject}",
        body=body,
        reply_to=student_email,
    )


def send_email_support_reply(*, student_email, full_name, subject, message):
    greeting = f"Hello {full_name}," if full_name else "Hello,"
    body = "\n".join(
        [
            greeting,
            "",
            "The AIHustle LMS support team replied to your Email Support request:",
            "",
            f"Subject: {subject}",
            "",
            message,
        ]
    )
    _send_email_message(
        to_email=student_email,
        subject=f"Re: {subject}",
        body=body,
    )


def send_support_ticket_notification(*, student_email, full_name, ticket):
    support_email = configured_support_email()
    if not support_email:
        return
    body = "\n".join(
        [
            "A student submitted a support request.",
            "",
            f"Ticket: {ticket['ticketId']}",
            f"Student: {full_name or 'Unknown student'} ({student_email or 'No email provided'})",
            f"Category: {ticket['category']}",
            f"Priority: {ticket['priority']}",
            f"Subject: {ticket['subject']}",
            "",
            ticket["description"],
        ]
    )
    try:
        _send_email_message(
            to_email=support_email,
            subject=f"AIHustle LMS support ticket: {ticket['ticketId']}",
            body=body,
            reply_to=student_email or None,
        )
    except SupportEmailError as exc:
        logger.warning("Support ticket notification email failed: %s", exc)


def ensure_support_indexes():
    tickets = collection("supporttickets")
    tickets.create_index("ticketId", unique=True, name="support_ticket_id_unique")
    tickets.create_index([("userId", 1), ("updatedAt", -1)], name="support_ticket_user_idx")
    complaints = collection("complaints")
    complaints.create_index("complaintId", unique=True, name="complaint_id_unique")
    complaints.create_index([("userId", 1), ("createdAt", -1)], name="complaint_user_idx")
