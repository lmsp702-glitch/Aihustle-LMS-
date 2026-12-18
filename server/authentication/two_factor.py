import hashlib
import logging
import re
import secrets
import smtplib
from datetime import datetime, timedelta, timezone

from bson import ObjectId
from bson.errors import InvalidId
from django.conf import settings
from django.contrib.auth.hashers import check_password, make_password
from django.core.mail import BadHeaderError, EmailMultiAlternatives
from django.template.loader import render_to_string
from pymongo import ReturnDocument

from authentication.services import (
    EmailVerificationConfigurationError,
    EmailVerificationDeliveryError,
    EmailVerificationRateLimitError,
    _formatted_email_sender,
    _validate_email_configuration,
)
from core.mongodb import collection


logger = logging.getLogger(__name__)
TWO_FACTOR_OTP_TTL = timedelta(minutes=5)
TWO_FACTOR_RESEND_DELAY = timedelta(seconds=60)
TWO_FACTOR_MAX_ATTEMPTS = 5
TWO_FACTOR_CHALLENGE_COLLECTION = "two_factor_challenges"

_PURPOSE_COPY = {
    "login": {
        "subject": "Your sign-in verification code | AIHustle LMS",
        "heading": "Confirm Your Sign-In",
        "intro": "Enter the 6-digit security code below to finish signing in to your AIHustle LMS account.",
    },
    "enable": {
        "subject": "Enable two-factor authentication | AIHustle LMS",
        "heading": "Enable Two-Factor Authentication",
        "intro": "Enter the 6-digit security code below to turn on email two-factor authentication for your AIHustle LMS account.",
    },
    "disable": {
        "subject": "Disable two-factor authentication | AIHustle LMS",
        "heading": "Disable Two-Factor Authentication",
        "intro": "Enter the 6-digit security code below to turn off email two-factor authentication for your AIHustle LMS account.",
    },
}


class TwoFactorExpiredError(ValueError):
    pass


class TwoFactorInvalidCodeError(ValueError):
    pass


def mask_email(email):
    value = str(email or "").strip()
    if "@" not in value:
        return ""
    local_part, domain = value.split("@", 1)
    if not local_part or not domain:
        return ""
    stars = "*" * max(3, min(8, len(local_part) - 1))
    return f"{local_part[0]}{stars}@{domain}"


def is_two_factor_enabled(user):
    return isinstance(user, dict) and user.get("twoFactorEnabled") is True


def _challenge_token_hash(challenge_token):
    return hashlib.sha256(str(challenge_token).encode("utf-8")).hexdigest()


def _user_id_str(user):
    if isinstance(user, dict):
        return str(user.get("_id") or user.get("id") or "").strip()
    return str(getattr(user, "id", "") or "").strip()


def _find_user_by_id(user_id):
    users = collection("users")
    try:
        object_id = ObjectId(str(user_id))
    except (InvalidId, TypeError):
        object_id = None
    if object_id is not None:
        found = users.find_one({"_id": object_id})
        if found is not None:
            return found
    return users.find_one({"_id": str(user_id)})


def _send_two_factor_email(recipient_email, code, purpose):
    _validate_email_configuration()
    copy = _PURPOSE_COPY.get(purpose, _PURPOSE_COPY["login"])
    message = EmailMultiAlternatives(
        subject=copy["subject"],
        body=(
            f"{copy['intro']}\n\n"
            f"Your 6-digit security code is {code}.\n"
            "This code expires in 5 minutes.\n\n"
            "If you did not request this code, you can safely ignore this email."
        ),
        from_email=_formatted_email_sender(),
        to=[recipient_email],
        reply_to=[settings.SUPPORT_EMAIL],
        headers={
            "Precedence": "transaction",
            "X-Auto-Response-Suppress": "All",
            "Auto-Submitted": "auto-generated",
        },
    )
    message.attach_alternative(
        render_to_string(
            "authentication/emails/two_factor_otp.html",
            {
                "logo_url": settings.AIHUSTLE_LOGO_URL,
                "heading": copy["heading"],
                "intro": copy["intro"],
                "security_code": code,
            },
        ),
        "text/html",
    )
    try:
        sent_count = message.send(fail_silently=False)
    except (OSError, smtplib.SMTPException, BadHeaderError) as exc:
        logger.warning(
            "Two-factor email was not accepted (error type %s).",
            type(exc).__name__,
        )
        raise EmailVerificationDeliveryError(
            "The security code email could not be sent."
        ) from exc
    if sent_count != 1:
        raise EmailVerificationDeliveryError(
            "The security code email could not be sent."
        )


def _as_utc(value):
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


def _lookup_active_challenge(challenge_token, *, expected_purposes, user_id=None):
    token = str(challenge_token or "").strip()
    if not token:
        raise TwoFactorExpiredError("The verification request has expired. Please start again.")
    challenges = collection(TWO_FACTOR_CHALLENGE_COLLECTION)
    challenge = challenges.find_one({"token_hash": _challenge_token_hash(token)})
    if not challenge or challenge.get("consumed"):
        raise TwoFactorExpiredError("The verification request has expired. Please start again.")
    if expected_purposes and challenge.get("purpose") not in expected_purposes:
        raise TwoFactorExpiredError("The verification request has expired. Please start again.")
    if user_id is not None and str(challenge.get("user_id")) != str(user_id):
        raise TwoFactorExpiredError("The verification request has expired. Please start again.")
    now = datetime.now(timezone.utc)
    expires_at = _as_utc(challenge.get("expires_at"))
    if expires_at is None or expires_at <= now:
        raise TwoFactorExpiredError("The verification request has expired. Please start again.")
    return challenge


def create_two_factor_challenge(user, *, purpose):
    if purpose not in _PURPOSE_COPY:
        raise ValueError("Unsupported two-factor challenge purpose.")
    _validate_email_configuration()

    user_id = _user_id_str(user)
    email = str((user or {}).get("email") or "").strip().lower()
    if not user_id or not email:
        raise ValueError("A registered email address is required for two-factor authentication.")

    challenges = collection(TWO_FACTOR_CHALLENGE_COLLECTION)
    challenges.create_index("token_hash", unique=True, name="two_factor_token_unique")
    challenges.create_index(
        "expires_at",
        expireAfterSeconds=0,
        name="two_factor_expiry",
    )

    now = datetime.now(timezone.utc)
    challenge_token = secrets.token_urlsafe(32)
    token_hash = _challenge_token_hash(challenge_token)
    code = f"{secrets.randbelow(1_000_000):06d}"

    challenges.insert_one({
        "token_hash": token_hash,
        "user_id": user_id,
        "email": email,
        "purpose": purpose,
        "code_hash": make_password(code),
        "attempts": 0,
        "consumed": False,
        "sent_at": now,
        "expires_at": now + TWO_FACTOR_OTP_TTL,
        "created_at": now,
    })

    try:
        _send_two_factor_email(email, code, purpose)
    except (EmailVerificationConfigurationError, EmailVerificationDeliveryError):
        challenges.delete_one({"token_hash": token_hash})
        raise

    return {
        "requiresTwoFactor": True,
        "action": purpose,
        "challengeToken": challenge_token,
        "maskedEmail": mask_email(email),
        "resendAfterSeconds": int(TWO_FACTOR_RESEND_DELAY.total_seconds()),
        "expiresInSeconds": int(TWO_FACTOR_OTP_TTL.total_seconds()),
    }


def resend_two_factor_challenge(challenge_token, *, expected_purposes, user_id=None):
    _validate_email_configuration()
    challenge = _lookup_active_challenge(
        challenge_token,
        expected_purposes=expected_purposes,
        user_id=user_id,
    )

    now = datetime.now(timezone.utc)
    sent_at = _as_utc(challenge.get("sent_at"))
    if sent_at is not None:
        elapsed = (now - sent_at).total_seconds()
        if elapsed < TWO_FACTOR_RESEND_DELAY.total_seconds():
            raise EmailVerificationRateLimitError(
                max(1, int(TWO_FACTOR_RESEND_DELAY.total_seconds() - elapsed))
            )

    code = f"{secrets.randbelow(1_000_000):06d}"
    new_hash = make_password(code)
    new_expiry = now + TWO_FACTOR_OTP_TTL
    challenges = collection(TWO_FACTOR_CHALLENGE_COLLECTION)
    challenges.update_one(
        {"_id": challenge["_id"]},
        {
            "$set": {
                "code_hash": new_hash,
                "attempts": 0,
                "sent_at": now,
                "expires_at": new_expiry,
            }
        },
    )

    try:
        _send_two_factor_email(challenge["email"], code, challenge["purpose"])
    except (EmailVerificationConfigurationError, EmailVerificationDeliveryError):
        challenges.update_one(
            {"_id": challenge["_id"]},
            {
                "$set": {
                    "code_hash": challenge["code_hash"],
                    "attempts": challenge.get("attempts", 0),
                    "sent_at": challenge.get("sent_at"),
                    "expires_at": challenge["expires_at"],
                }
            },
        )
        raise

    return {
        "requiresTwoFactor": True,
        "action": challenge["purpose"],
        "challengeToken": str(challenge_token).strip(),
        "maskedEmail": mask_email(challenge["email"]),
        "resendAfterSeconds": int(TWO_FACTOR_RESEND_DELAY.total_seconds()),
        "expiresInSeconds": int(TWO_FACTOR_OTP_TTL.total_seconds()),
    }


def verify_two_factor_challenge(challenge_token, code, *, expected_purposes, user_id=None):
    normalized_code = str(code or "").strip()
    if not re.fullmatch(r"\d{6}", normalized_code):
        raise TwoFactorInvalidCodeError("Enter the 6-digit verification code.")

    challenge = _lookup_active_challenge(
        challenge_token,
        expected_purposes=expected_purposes,
        user_id=user_id,
    )
    if challenge.get("attempts", 0) >= TWO_FACTOR_MAX_ATTEMPTS:
        raise TwoFactorInvalidCodeError("Too many incorrect codes. Request a new security code.")

    challenges = collection(TWO_FACTOR_CHALLENGE_COLLECTION)
    if not check_password(normalized_code, challenge.get("code_hash", "")):
        challenges.update_one(
            {
                "_id": challenge["_id"],
                "attempts": {"$lt": TWO_FACTOR_MAX_ATTEMPTS},
            },
            {"$inc": {"attempts": 1}},
        )
        raise TwoFactorInvalidCodeError("The verification code is invalid or expired.")

    now = datetime.now(timezone.utc)
    consumed = challenges.find_one_and_update(
        {
            "_id": challenge["_id"],
            "code_hash": challenge["code_hash"],
            "consumed": False,
            "attempts": {"$lt": TWO_FACTOR_MAX_ATTEMPTS},
            "expires_at": {"$gt": now},
        },
        {"$set": {"consumed": True, "consumed_at": now}},
        return_document=ReturnDocument.AFTER,
    )
    if consumed is None:
        raise TwoFactorExpiredError("The verification request has expired. Please start again.")

    user = _find_user_by_id(challenge["user_id"])
    if user is None:
        raise TwoFactorExpiredError("Your account could not be found.")
    return consumed, user


def cancel_two_factor_challenge(challenge_token, *, expected_purposes, user_id=None):
    challenge = _lookup_active_challenge(
        challenge_token,
        expected_purposes=expected_purposes,
        user_id=user_id,
    )
    collection(TWO_FACTOR_CHALLENGE_COLLECTION).update_one(
        {"_id": challenge["_id"]},
        {"$set": {"consumed": True, "cancelled_at": datetime.now(timezone.utc)}},
    )
