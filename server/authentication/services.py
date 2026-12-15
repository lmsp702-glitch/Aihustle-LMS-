import hashlib
import logging
import re
import secrets
import smtplib
from datetime import datetime, timedelta, timezone

import jwt
from bson import ObjectId
from bson.errors import InvalidId
from django.conf import settings
from django.contrib.auth.hashers import check_password, make_password
from django.core.mail import BadHeaderError, EmailMultiAlternatives
from django.template.loader import render_to_string
from pymongo.errors import DuplicateKeyError, PyMongoError

from authentication.approval import (
    hustler_access_error,
    hustler_authentication_error,
    is_hustler_account,
)
from core.admin_notifications import create_main_admin_notification
from core.mongodb import collection


logger = logging.getLogger(__name__)
VALID_ROLES = {"main_admin", "college_admin", "student"}
EMAIL_VERIFICATION_TTL = timedelta(minutes=10)
EMAIL_VERIFICATION_RESEND_DELAY = timedelta(seconds=60)
EMAIL_VERIFICATION_MAX_ATTEMPTS = 5
PASSWORD_RESET_TTL = timedelta(minutes=15)
PASSWORD_RESET_RESEND_DELAY = timedelta(seconds=60)


class EmailVerificationConfigurationError(Exception):
    pass


class EmailVerificationDeliveryError(Exception):
    pass


class EmailVerificationRateLimitError(Exception):
    def __init__(self, retry_after_seconds):
        self.retry_after_seconds = retry_after_seconds
        super().__init__("Please wait before requesting another verification code.")


class PasswordResetDeliveryError(Exception):
    pass


class PasswordResetTokenError(ValueError):
    pass


class HustlerAccessDenied(ValueError):
    pass


class HustlerAccountNotFound(LookupError):
    pass


class GoogleHustlerAccountConflict(ValueError):
    pass


def create_user(
    name,
    email,
    password,
    role="student",
    username=None,
    registration_details=None,
):
    if role not in VALID_ROLES:
        raise ValueError("Invalid role.")
    if role != "student":
        raise ValueError("Only student accounts may be created by public registration.")
    if not username:
        raise ValueError("A username is required for Hustler accounts.")
    if not re.fullmatch(r"[a-zA-Z0-9._-]{3,30}", username.strip()):
        raise ValueError("Username must contain 3 to 30 valid characters.")
    users = collection("users")
    users.create_index("email", unique=True)
    users.create_index(
        [("username", 1)],
        unique=True,
        partialFilterExpression={"username": {"$type": "string"}},
        name="username_unique",
    )
    normalized_email = email.strip().lower()
    normalized_username = username.strip().lower()
    user = {
        "name": name.strip(),
        "fullName": name.strip(),
        "email": normalized_email,
        "username": normalized_username,
        "password_hash": make_password(password),
        "role": role,
        "accountType": "hustler",
        "studentType": "independent",
        "is_active": True,
        "status": "pending",
        "approvalStatus": "pending",
        "email_verified": True,
        "created_at": datetime.now(timezone.utc),
    }
    if registration_details:
        user["registrationDetails"] = registration_details
    try:
        result = users.insert_one(user)
    except DuplicateKeyError as exc:
        raise ValueError("The email or username is already in use.") from exc
    user["_id"] = result.inserted_id
    try:
        create_main_admin_notification(
            event_key=f"hustler-registration:{user['_id']}",
            notification_type="independent_student_registered",
            title="New Hustler registration",
            message=(
                f"{user['fullName']} ({user['email']}) submitted a Hustler registration "
                "awaiting administrator approval."
            ),
            metadata={"studentId": str(user["_id"])},
        )
    except (PyMongoError, RuntimeError):
        logger.exception(
            "The Hustler account was created, but its administrator notification could not be saved.",
            extra={"student_id": str(user["_id"])},
        )
    return user


def create_privileged_user(name, email, password, role, username=None):
    if role not in {"main_admin", "college_admin"}:
        raise ValueError("Invalid privileged role.")
    if role == "main_admin" and not username:
        raise ValueError("A username is required for the main administrator.")
    if username and not re.fullmatch(r"[a-zA-Z0-9._-]{3,30}", username.strip()):
        raise ValueError("Username must contain 3 to 30 valid characters.")
    users = collection("users")
    users.create_index("email", unique=True)
    users.create_index(
        [("username", 1)],
        unique=True,
        partialFilterExpression={"username": {"$type": "string"}},
        name="username_unique",
    )
    if role == "main_admin":
        users.create_index(
            [("role", 1)],
            unique=True,
            partialFilterExpression={"role": "main_admin"},
            name="main_admin_role_unique",
        )
    user = {
        "name": name.strip(),
        "email": email.strip().lower(),
        "password_hash": make_password(password),
        "role": role,
        "is_active": True,
        "created_at": datetime.now(timezone.utc),
    }
    if username:
        user["username"] = username.strip().lower()
    try:
        result = users.insert_one(user)
    except DuplicateKeyError as exc:
        key_pattern = (exc.details or {}).get("keyPattern", {})
        if role == "main_admin" and key_pattern == {"role": 1}:
            raise ValueError("A main_admin account already exists.") from exc
        raise ValueError("The email or username is already in use.") from exc
    user["_id"] = result.inserted_id
    return user


def authenticate_user(email, password):
    identifier = email.strip().lower()
    user = collection("users").find_one(
        {"$or": [{"email": identifier}, {"username": identifier}]}
    )
    if not user:
        return None
    if not check_password(password, user.get("password_hash", "")):
        return None
    if not user.get("is_active", True) and not hustler_access_error(user):
        return None
    return user


def get_google_hustler(identity):
    email = identity["email"].strip().lower()
    users = collection("users")
    user = users.find_one({"email": email})
    if user is None:
        raise HustlerAccountNotFound("Account not found. Please sign up.")

    if not is_hustler_account(user):
        raise GoogleHustlerAccountConflict(
            "This Google account is not linked to a Hustler account."
        )
    access_error = hustler_authentication_error(user)
    if access_error:
        raise HustlerAccessDenied(access_error)
    return user


def register_google_hustler(identity):
    email = identity["email"].strip().lower()
    users = collection("users")
    existing_user = users.find_one({"email": email})
    if existing_user is not None:
        _raise_google_registration_conflict(existing_user)

    name = identity.get("name") or email.split("@", 1)[0]
    username = _google_username(users, email)
    try:
        return create_user(
            name=name,
            email=email,
            password=secrets.token_urlsafe(32),
            username=username,
            role="student",
        )
    except ValueError:
        existing_user = users.find_one({"email": email})
        if existing_user is not None:
            _raise_google_registration_conflict(existing_user)
        raise


def _raise_google_registration_conflict(user):
    if is_hustler_account(user):
        access_error = hustler_access_error(user)
        if access_error:
            raise HustlerAccessDenied(access_error)
        raise GoogleHustlerAccountConflict(
            "A Hustler account already exists. Please log in."
        )
    raise GoogleHustlerAccountConflict(
        "This Google email is already linked to another account."
    )


def _google_username(users, email):
    base = re.sub(r"[^a-z0-9._-]", "", email.split("@", 1)[0].lower()).strip("._-")
    base = (base or "learner")[:24]
    if len(base) < 3:
        base = f"{base}user"
    for suffix in range(1000):
        username = base if suffix == 0 else f"{base[:24-len(str(suffix))]}{suffix}"
        if users.find_one({"username": username}) is None:
            return username
    raise ValueError("A unique username could not be generated for this Google account.")


def _validate_email_configuration():
    missing = []
    email_host = (settings.EMAIL_HOST or "").strip().lower()
    email_host_user = getattr(settings, "EMAIL_HOST_USER", "").strip()
    email_host_password = getattr(settings, "EMAIL_HOST_PASSWORD", "")
    is_gmail = email_host in {"smtp.gmail.com", "smtp.googlemail.com"}
    if not email_host:
        missing.append("EMAIL_HOST (or GMAIL_USER and GMAIL_APP_PASSWORD)")
    if not settings.DEFAULT_FROM_EMAIL:
        missing.append("DEFAULT_FROM_EMAIL (or EMAIL_FROM)")
    if is_gmail:
        if not email_host_user:
            missing.append("GMAIL_USER (or EMAIL_HOST_USER)")
        if not email_host_password:
            missing.append("GMAIL_APP_PASSWORD (or EMAIL_HOST_PASSWORD)")
    elif bool(email_host_user) != bool(email_host_password):
        missing.append(
            "EMAIL_HOST_PASSWORD (or GMAIL_APP_PASSWORD)"
            if email_host_user
            else "EMAIL_HOST_USER (or GMAIL_USER)"
        )
    if not 1 <= settings.EMAIL_PORT <= 65535:
        missing.append("EMAIL_PORT (must be between 1 and 65535)")
    if settings.EMAIL_USE_TLS and settings.EMAIL_USE_SSL:
        raise EmailVerificationConfigurationError(
            "Email delivery settings are inconsistent: enable only one of "
            "EMAIL_USE_TLS or EMAIL_USE_SSL."
        )
    if missing:
        raise EmailVerificationConfigurationError(
            "Email delivery configuration is incomplete. Configure: "
            + ", ".join(dict.fromkeys(missing))
        )


def _formatted_email_sender():
    from_email = settings.DEFAULT_FROM_EMAIL.strip()
    if "<" in from_email and ">" in from_email:
        return from_email
    return f"{settings.EMAIL_FROM_NAME.strip() or 'AIHustle LMS'} <{from_email}>"


def _password_reset_token_hash(token):
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def request_password_reset(email):
    _validate_email_configuration()

    normalized_email = email.strip().lower()
    users = collection("users")
    user = users.find_one({"email": normalized_email})
    if not user:
        return

    reset_tokens = collection("password_reset_tokens")
    reset_tokens.create_index("email", unique=True, name="password_reset_email_unique")
    reset_tokens.create_index(
        "expires_at",
        expireAfterSeconds=0,
        name="password_reset_expiry",
    )
    now = datetime.now(timezone.utc)
    previous = reset_tokens.find_one({"email": normalized_email})
    if previous and previous.get("sent_at"):
        sent_at = previous["sent_at"]
        if sent_at.tzinfo is None:
            sent_at = sent_at.replace(tzinfo=timezone.utc)
        if (now - sent_at).total_seconds() < PASSWORD_RESET_RESEND_DELAY.total_seconds():
            return

    token = secrets.token_urlsafe(32)
    token_hash = _password_reset_token_hash(token)
    reset_tokens.update_one(
        {"email": normalized_email},
        {
            "$set": {
                "email": normalized_email,
                "token_hash": token_hash,
                "sent_at": now,
                "expires_at": now + PASSWORD_RESET_TTL,
            },
            "$unset": {"used_at": ""},
        },
        upsert=True,
    )
    reset_url = (
        f"{settings.FRONTEND_URL}/reset-password"
        f"?token={token}"
    )
    try:
        message = EmailMultiAlternatives(
            subject="Reset your password | AIHustle LMS",
            body=(
                "We received a request to reset your AIHustle LMS password.\n\n"
                f"Reset your password using this link: {reset_url}\n\n"
                "This link expires in 15 minutes and can only be used once. "
                "If you did not request a password reset, you can safely ignore "
                "this email."
            ),
            from_email=_formatted_email_sender(),
            to=[normalized_email],
            reply_to=[settings.SUPPORT_EMAIL],
            headers={
                "Precedence": "transaction",
                "X-Auto-Response-Suppress": "All",
            },
        )
        message.attach_alternative(
            render_to_string(
                "authentication/emails/password_reset.html",
                {
                    "logo_url": settings.AIHUSTLE_LOGO_URL,
                    "reset_url": reset_url,
                },
            ),
            "text/html",
        )
        if message.send(fail_silently=False) != 1:
            raise PasswordResetDeliveryError(
                "The password reset email could not be sent."
            )
    except PasswordResetDeliveryError:
        reset_tokens.delete_one({"email": normalized_email, "token_hash": token_hash})
        raise
    except (OSError, smtplib.SMTPException, BadHeaderError) as exc:
        reset_tokens.delete_one({"email": normalized_email, "token_hash": token_hash})
        logger.warning(
            "Password reset email was not accepted (error type %s).",
            type(exc).__name__,
        )
        raise PasswordResetDeliveryError(
            "The password reset email could not be sent."
        ) from exc


def is_password_reset_token_valid(token):
    now = datetime.now(timezone.utc)
    return collection("password_reset_tokens").find_one(
        {
            "token_hash": _password_reset_token_hash(token),
            "expires_at": {"$gt": now},
            "used_at": {"$exists": False},
        }
    ) is not None


def reset_password_with_token(token, password):
    now = datetime.now(timezone.utc)
    reset = collection("password_reset_tokens").find_one_and_update(
        {
            "token_hash": _password_reset_token_hash(token),
            "expires_at": {"$gt": now},
            "used_at": {"$exists": False},
        },
        {"$set": {"used_at": now}},
    )
    if not reset:
        raise PasswordResetTokenError(
            "This password reset link is invalid or has expired."
        )
    result = collection("users").update_one(
        {"email": reset["email"]},
        {"$set": {"password_hash": make_password(password)}},
    )
    if result.matched_count != 1:
        raise PasswordResetTokenError(
            "This password reset link is invalid or has expired."
        )


def send_registration_email_code(email):
    _validate_email_configuration()

    normalized_email = email.strip().lower()
    users = collection("users")
    if users.find_one({"email": normalized_email}):
        raise ValueError("An account with this email already exists.")

    challenges = collection("email_verifications")
    challenges.create_index("email", unique=True, name="email_verification_email_unique")
    challenges.create_index(
        "expires_at",
        expireAfterSeconds=0,
        name="email_verification_expiry",
    )
    now = datetime.now(timezone.utc)
    previous = challenges.find_one({"email": normalized_email})
    if previous and previous.get("sent_at"):
        sent_at = previous["sent_at"]
        if sent_at.tzinfo is None:
            sent_at = sent_at.replace(tzinfo=timezone.utc)
        elapsed = (now - sent_at).total_seconds()
        if elapsed < EMAIL_VERIFICATION_RESEND_DELAY.total_seconds():
            raise EmailVerificationRateLimitError(
                max(1, int(EMAIL_VERIFICATION_RESEND_DELAY.total_seconds() - elapsed))
            )

    code = f"{secrets.randbelow(1_000_000):06d}"
    challenge_id = secrets.token_urlsafe(18)
    challenges.update_one(
        {"email": normalized_email},
        {
            "$set": {
                "email": normalized_email,
                "challenge_id": challenge_id,
                "code_hash": make_password(code),
                "attempts": 0,
                "sent_at": now,
                "expires_at": now + EMAIL_VERIFICATION_TTL,
            },
            "$unset": {"verified_token_hash": "", "verified_until": ""},
        },
        upsert=True,
    )
    try:
        message = EmailMultiAlternatives(
            subject="Verify your email address | AIHustle LMS",
            body=(
                f"Welcome to AIHustle! Please verify your email address to complete "
                f"your registration.\n\nYour verification code is {code}. "
                "It expires in 10 minutes.\n\nIf you did not create an AIHustle "
                "account, you can safely ignore this email.\n\n"
                "© AIHustle LMS. All rights reserved."
            ),
            from_email=_formatted_email_sender(),
            to=[normalized_email],
            reply_to=[settings.SUPPORT_EMAIL],
            headers={
                "Precedence": "transaction",
                "X-Auto-Response-Suppress": "All",
                "Auto-Submitted": "auto-generated",
            },
        )
        message.attach_alternative(
            render_to_string(
                "authentication/emails/email_verification.html",
                {
                    "logo_url": settings.AIHUSTLE_LOGO_URL,
                    "verification_code": code,
                },
            ),
            "text/html",
        )
        sent_count = message.send(fail_silently=False)
    except (OSError, smtplib.SMTPException, BadHeaderError) as exc:
        logger.warning(
            "Registration verification email was not accepted (error type %s).",
            type(exc).__name__,
        )
        challenges.delete_one(
            {"email": normalized_email, "challenge_id": challenge_id}
        )
        raise EmailVerificationDeliveryError(
            "The verification email could not be sent."
        ) from exc
    if sent_count != 1:
        challenges.delete_one(
            {"email": normalized_email, "challenge_id": challenge_id}
        )
        raise EmailVerificationDeliveryError(
            "The verification email could not be sent."
        )
    logger.info("Registration verification email accepted by SMTP.")
    return EMAIL_VERIFICATION_RESEND_DELAY.seconds


def verify_registration_email_code(email, code):
    normalized_email = email.strip().lower()
    normalized_code = str(code).strip()
    now = datetime.now(timezone.utc)
    challenges = collection("email_verifications")
    challenge = challenges.find_one(
        {"email": normalized_email, "expires_at": {"$gt": now}}
    )
    if not challenge or not challenge.get("code_hash"):
        raise ValueError("The verification code is invalid or expired.")
    expires_at = challenge.get("expires_at")
    if expires_at is not None:
        if expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=timezone.utc)
        if expires_at <= now:
            raise ValueError("The verification code is invalid or expired.")
    if challenge.get("attempts", 0) >= EMAIL_VERIFICATION_MAX_ATTEMPTS:
        raise ValueError("Too many incorrect codes. Request a new verification email.")
    if not check_password(normalized_code, challenge["code_hash"]):
        challenges.update_one(
            {
                "_id": challenge["_id"],
                "attempts": {"$lt": EMAIL_VERIFICATION_MAX_ATTEMPTS},
            },
            {"$inc": {"attempts": 1}},
        )
        raise ValueError("The verification code is invalid or expired.")

    verification_token = secrets.token_urlsafe(32)
    result = challenges.update_one(
        {
            "_id": challenge["_id"],
            "code_hash": challenge["code_hash"],
            "attempts": {"$lt": EMAIL_VERIFICATION_MAX_ATTEMPTS},
            "expires_at": {"$gt": now},
        },
        {
            "$set": {
                "verified_token_hash": hashlib.sha256(
                    verification_token.encode("utf-8")
                ).hexdigest(),
                "verified_until": now + EMAIL_VERIFICATION_TTL,
                "expires_at": now + EMAIL_VERIFICATION_TTL,
            },
            "$unset": {"code_hash": ""},
        },
    )
    if result.modified_count != 1:
        raise ValueError("The verification code is invalid or expired.")
    return verification_token


def consume_registration_email_verification(email, verification_token):
    token_hash = hashlib.sha256(verification_token.encode("utf-8")).hexdigest()
    result = collection("email_verifications").delete_one(
        {
            "email": email.strip().lower(),
            "verified_token_hash": token_hash,
            "verified_until": {"$gt": datetime.now(timezone.utc)},
        }
    )
    return result.deleted_count == 1


def issue_token(user, token_type, expires_at):
    return jwt.encode(
        {
            "sub": str(user["_id"]),
            "type": token_type,
            "role": user["role"],
            "exp": expires_at,
            "iat": datetime.now(timezone.utc),
        },
        settings.SECRET_KEY,
        algorithm="HS256",
    )


def issue_token_pair(user):
    access_error = hustler_authentication_error(user)
    if access_error:
        raise HustlerAccessDenied(access_error)
    now = datetime.now(timezone.utc)
    access_expiry = now + timedelta(minutes=settings.JWT_ACCESS_TOKEN_MINUTES)
    refresh_expiry = now + timedelta(days=settings.JWT_REFRESH_TOKEN_DAYS)
    return {
        "access": issue_token(user, "access", access_expiry),
        "refresh": issue_token(user, "refresh", refresh_expiry),
        "token_type": "Bearer",
        "expires_in": settings.JWT_ACCESS_TOKEN_MINUTES * 60,
    }


def refresh_access_token(token):
    payload = jwt.decode(token, settings.SECRET_KEY, algorithms=["HS256"])
    if payload.get("type") != "refresh":
        raise jwt.InvalidTokenError("A refresh token is required.")
    try:
        user_id = ObjectId(payload["sub"])
    except (InvalidId, KeyError, TypeError) as exc:
        raise jwt.InvalidTokenError("The token subject is invalid.") from exc
    user = collection("users").find_one({"_id": user_id})
    if not user or not user.get("is_active", True):
        raise jwt.InvalidTokenError("The user account is unavailable.")
    if hustler_authentication_error(user):
        raise jwt.InvalidTokenError("The Hustler account is not approved.")
    expiry = datetime.now(timezone.utc) + timedelta(minutes=settings.JWT_ACCESS_TOKEN_MINUTES)
    return issue_token(user, "access", expiry)
