import hashlib
import json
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
from django.http import HttpResponse
from pymongo.errors import DuplicateKeyError, PyMongoError
from rest_framework import serializers, status
from rest_framework.parsers import JSONParser
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from authentication.approval import normalize_account_type
from authentication.services import (
    EmailVerificationConfigurationError,
    EmailVerificationDeliveryError,
    EmailVerificationRateLimitError,
    _formatted_email_sender,
    _validate_email_configuration,
)
from authentication.two_factor import (
    TwoFactorExpiredError,
    TwoFactorInvalidCodeError,
    cancel_two_factor_challenge,
    create_two_factor_challenge,
    is_two_factor_enabled,
    mask_email,
    resend_two_factor_challenge,
    verify_two_factor_challenge,
)
from core.mongo import serialize_document
from core.mongodb import collection


logger = logging.getLogger(__name__)
USERNAME_PATTERN = re.compile(r"^[A-Za-z0-9._-]{3,30}$")
EMAIL_PATTERN = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
EMAIL_CHANGE_TTL = timedelta(minutes=10)
EMAIL_CHANGE_MAX_ATTEMPTS = 5


def _object_id(value):
    try:
        return ObjectId(str(value))
    except (InvalidId, TypeError):
        return None


def _find_user(user_id):
    users = collection("users")
    oid = _object_id(user_id)
    if oid is not None:
        doc = users.find_one({"_id": oid})
        if doc is not None:
            return doc
    return users.find_one({"_id": str(user_id)})


def _college_name_for_user(user):
    college_id = user.get("collegeId") or user.get("college_id")
    if not college_id:
        return None
    candidates = [college_id]
    oid = _object_id(college_id)
    if oid is not None:
        candidates.append(oid)
    college = collection("colleges").find_one({"_id": {"$in": candidates}})
    return college.get("name") if college else None


def _settings_account(user, college_name=None):
    document = serialize_document(user) or {}
    full_name = document.get("fullName") or document.get("name") or ""
    email = document.get("email") or ""
    account_type = normalize_account_type(document)
    return {
        "id": document.get("id") or document.get("_id") or "",
        "fullName": full_name,
        "name": full_name,
        "username": document.get("username") or "",
        "studentId": document.get("studentId") or "",
        "email": email,
        "pendingEmail": document.get("pendingEmail") or "",
        "accountType": account_type,
        "studentType": document.get("studentType"),
        "role": document.get("role") or "student",
        "collegeId": document.get("collegeId") or document.get("college_id"),
        "collegeName": college_name,
        "hasPassword": bool(user.get("password_hash")),
        "twoFactorEnabled": user.get("twoFactorEnabled") is True,
        "twoFactorEnabledAt": document.get("twoFactorEnabledAt"),
        "twoFactorEmail": mask_email(email),
        "googleConnected": bool(document.get("googleConnected") or document.get("googleId")),
        "googleEmail": document.get("googleEmail") or (email if document.get("googleId") else ""),
    }


class SettingsProfileUpdateSerializer(serializers.Serializer):
    fullName = serializers.CharField(min_length=2, max_length=120, trim_whitespace=True)
    username = serializers.CharField(min_length=3, max_length=64, trim_whitespace=True, required=False)


class SettingsPasswordSerializer(serializers.Serializer):
    currentPassword = serializers.CharField(write_only=True, trim_whitespace=False)
    newPassword = serializers.CharField(write_only=True, min_length=8, max_length=128, trim_whitespace=False)

    def validate_newPassword(self, value):
        if len(value.encode("utf-8")) > 72:
            raise serializers.ValidationError("Password must be no more than 72 UTF-8 bytes.")
        return value


class SettingsEmailChangeRequestSerializer(serializers.Serializer):
    email = serializers.EmailField(max_length=254)


class SettingsEmailChangeVerifySerializer(serializers.Serializer):
    code = serializers.RegexField(r"^\d{8}$", trim_whitespace=True)


class SettingsTwoFactorChallengeSerializer(serializers.Serializer):
    action = serializers.ChoiceField(choices=("enable", "disable"))


class SettingsTwoFactorResendSerializer(serializers.Serializer):
    challengeToken = serializers.CharField(max_length=512, trim_whitespace=True)


class SettingsTwoFactorVerifySerializer(serializers.Serializer):
    challengeToken = serializers.CharField(max_length=512, trim_whitespace=True)
    code = serializers.RegexField(r"^\d{6}$", trim_whitespace=True)


class SettingsDeleteAccountSerializer(serializers.Serializer):
    password = serializers.CharField(required=False, allow_blank=True, trim_whitespace=False)
    confirmText = serializers.CharField(trim_whitespace=True)


class SettingsRootView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        user = _find_user(request.user.id)
        if user is None:
            return Response(
                {"message": "Account could not be found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        return Response({
            "account": _settings_account(user, _college_name_for_user(user)),
        })


class SettingsUsernameAvailabilityView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        raw_username = str(request.query_params.get("username") or "").strip().lower()
        if not USERNAME_PATTERN.fullmatch(raw_username):
            return Response(
                {"message": "Username must contain 3 to 30 letters, numbers, dots, underscores, or hyphens."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        user = _find_user(request.user.id)
        if user is None:
            return Response({"message": "Account could not be found."}, status=status.HTTP_404_NOT_FOUND)
        current_username = str(user.get("username") or "").strip().lower()
        if raw_username == current_username:
            return Response({"available": True, "isCurrent": True})
        taken = collection("users").find_one({
            "_id": {"$ne": user["_id"]},
            "username": {"$regex": f"^{re.escape(raw_username)}$", "$options": "i"},
        }) is not None
        return Response({"available": not taken, "isCurrent": False})


class SettingsProfileView(APIView):
    permission_classes = [IsAuthenticated]
    parser_classes = [JSONParser]

    def patch(self, request):
        serializer = SettingsProfileUpdateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = _find_user(request.user.id)
        if user is None:
            return Response({"message": "Account could not be found."}, status=status.HTTP_404_NOT_FOUND)

        full_name = serializer.validated_data["fullName"].strip()
        is_college_student = user.get("studentType") == "college" or user.get("accountType") == "College Student"
        updates = {"fullName": full_name, "name": full_name}

        if not is_college_student:
            raw_username = str(serializer.validated_data.get("username") or "").strip().lower()
            if not USERNAME_PATTERN.fullmatch(raw_username):
                return Response(
                    {"message": "Username must contain 3 to 30 letters, numbers, dots, underscores, or hyphens."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            duplicate = collection("users").find_one({
                "_id": {"$ne": user["_id"]},
                "username": {"$regex": f"^{re.escape(raw_username)}$", "$options": "i"},
            })
            if duplicate is not None:
                return Response({"message": "That username is already in use."}, status=status.HTTP_409_CONFLICT)
            updates["username"] = raw_username

        try:
            collection("users").update_one({"_id": user["_id"]}, {"$set": updates})
        except DuplicateKeyError:
            return Response({"message": "That username is already in use."}, status=status.HTTP_409_CONFLICT)

        updated_user = {**user, **updates}
        return Response({
            "account": _settings_account(updated_user, _college_name_for_user(updated_user)),
            "message": "Account settings saved.",
        })


class SettingsPasswordView(APIView):
    permission_classes = [IsAuthenticated]
    parser_classes = [JSONParser]

    def post(self, request):
        serializer = SettingsPasswordSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = _find_user(request.user.id)
        if user is None:
            return Response({"message": "Account could not be found."}, status=status.HTTP_404_NOT_FOUND)
        password_hash = user.get("password_hash")
        if not password_hash:
            return Response(
                {"message": "This Google-connected account does not have a password set."},
                status=status.HTTP_409_CONFLICT,
            )
        current_password = serializer.validated_data["currentPassword"]
        new_password = serializer.validated_data["newPassword"]
        if not check_password(current_password, password_hash):
            return Response({"message": "Your current password is incorrect."}, status=status.HTTP_400_BAD_REQUEST)
        if current_password == new_password:
            return Response(
                {"message": "Choose a new password different from your current password."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        collection("users").update_one(
            {"_id": user["_id"]},
            {"$set": {"password_hash": make_password(new_password)}},
        )
        return Response({"message": "Password changed successfully."})


class SettingsEmailChangeRequestView(APIView):
    permission_classes = [IsAuthenticated]
    parser_classes = [JSONParser]

    def post(self, request):
        if request.user.role != "student":
            return Response(
                {"message": "Only student accounts can change email here."},
                status=status.HTTP_403_FORBIDDEN,
            )
        serializer = SettingsEmailChangeRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        new_email = serializer.validated_data["email"].strip().lower()
        user = _find_user(request.user.id)
        if user is None:
            return Response({"message": "Account could not be found."}, status=status.HTTP_404_NOT_FOUND)
        if new_email == str(user.get("email") or "").strip().lower():
            return Response({"message": "Enter a new email address different from your current email."}, status=status.HTTP_400_BAD_REQUEST)
        if collection("users").find_one({"_id": {"$ne": user["_id"]}, "email": new_email}):
            return Response({"message": "That email address is already in use."}, status=status.HTTP_409_CONFLICT)

        try:
            _validate_email_configuration()
        except EmailVerificationConfigurationError as exc:
            return Response({"message": str(exc)}, status=status.HTTP_503_SERVICE_UNAVAILABLE)

        code = f"{secrets.randbelow(100_000_000):08d}"
        now = datetime.now(timezone.utc)
        challenges = collection("email_change_challenges")
        challenges.update_one(
            {"user_id": str(user["_id"])},
            {
                "$set": {
                    "user_id": str(user["_id"]),
                    "pendingEmail": new_email,
                    "code_hash": make_password(code),
                    "attempts": 0,
                    "expires_at": now + EMAIL_CHANGE_TTL,
                    "sent_at": now,
                }
            },
            upsert=True,
        )
        try:
            message = EmailMultiAlternatives(
                subject="Verify your new email address | AIHustle LMS",
                body=(
                    "Enter this 8-digit verification code in AIHustle LMS Settings to confirm your new email address:\n\n"
                    f"{code}\n\nThis code expires in 10 minutes."
                ),
                from_email=_formatted_email_sender(),
                to=[new_email],
                reply_to=[settings.SUPPORT_EMAIL],
            )
            if message.send(fail_silently=False) != 1:
                raise EmailVerificationDeliveryError("The verification code email could not be sent.")
        except (OSError, smtplib.SMTPException, BadHeaderError, EmailVerificationDeliveryError):
            challenges.delete_one({"user_id": str(user["_id"])})
            return Response({"message": "The verification code could not be sent."}, status=status.HTTP_502_BAD_GATEWAY)

        collection("users").update_one({"_id": user["_id"]}, {"$set": {"pendingEmail": new_email}})
        updated_user = {**user, "pendingEmail": new_email}
        return Response({
            "message": f"An 8-digit verification code was sent to {new_email}.",
            "account": _settings_account(updated_user, _college_name_for_user(updated_user)),
        })


class SettingsEmailChangeVerifyView(APIView):
    permission_classes = [IsAuthenticated]
    parser_classes = [JSONParser]

    def post(self, request):
        if request.user.role != "student":
            return Response({"message": "Only student accounts can change email here."}, status=status.HTTP_403_FORBIDDEN)
        serializer = SettingsEmailChangeVerifySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        user = _find_user(request.user.id)
        if user is None:
            return Response({"message": "Account could not be found."}, status=status.HTTP_404_NOT_FOUND)
        challenges = collection("email_change_challenges")
        challenge = challenges.find_one({"user_id": str(user["_id"])})
        now = datetime.now(timezone.utc)
        expires_at = challenge.get("expires_at") if challenge else None
        if expires_at is not None and expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=timezone.utc)
        if not challenge or expires_at is None or expires_at <= now:
            return Response({"message": "The verification code is invalid or expired."}, status=status.HTTP_400_BAD_REQUEST)
        if challenge.get("attempts", 0) >= EMAIL_CHANGE_MAX_ATTEMPTS:
            return Response({"message": "Too many incorrect attempts. Request a new verification code."}, status=status.HTTP_400_BAD_REQUEST)
        if not check_password(serializer.validated_data["code"], challenge.get("code_hash", "")):
            challenges.update_one({"_id": challenge["_id"]}, {"$inc": {"attempts": 1}})
            return Response({"message": "The verification code is invalid or expired."}, status=status.HTTP_400_BAD_REQUEST)

        new_email = challenge["pendingEmail"]
        if collection("users").find_one({"_id": {"$ne": user["_id"]}, "email": new_email}):
            return Response({"message": "That email address is already in use."}, status=status.HTTP_409_CONFLICT)

        collection("users").update_one(
            {"_id": user["_id"]},
            {"$set": {"email": new_email, "email_verified": True}, "$unset": {"pendingEmail": ""}},
        )
        challenges.delete_one({"_id": challenge["_id"]})
        updated_user = {**user, "email": new_email, "email_verified": True}
        updated_user.pop("pendingEmail", None)
        return Response({
            "message": "Email address updated successfully.",
            "account": _settings_account(updated_user, _college_name_for_user(updated_user)),
        })


class SettingsTwoFactorChallengeView(APIView):
    permission_classes = [IsAuthenticated]
    parser_classes = [JSONParser]

    def post(self, request):
        if request.user.role != "student":
            return Response(
                {"message": "Two-factor settings are only available for student accounts."},
                status=status.HTTP_403_FORBIDDEN,
            )
        serializer = SettingsTwoFactorChallengeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        action = serializer.validated_data["action"]

        user = _find_user(request.user.id)
        if user is None:
            return Response({"message": "Account could not be found."}, status=status.HTTP_404_NOT_FOUND)

        currently_enabled = is_two_factor_enabled(user)
        if action == "enable" and currently_enabled:
            return Response(
                {"message": "Two-factor authentication is already enabled."},
                status=status.HTTP_409_CONFLICT,
            )
        if action == "disable" and not currently_enabled:
            return Response(
                {"message": "Two-factor authentication is already disabled."},
                status=status.HTTP_409_CONFLICT,
            )

        try:
            challenge = create_two_factor_challenge(user, purpose=action)
        except EmailVerificationConfigurationError as exc:
            return Response({"message": str(exc)}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
        except EmailVerificationDeliveryError as exc:
            return Response({"message": str(exc)}, status=status.HTTP_502_BAD_GATEWAY)
        except ValueError as exc:
            return Response({"message": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        return Response(challenge)


class SettingsTwoFactorResendView(APIView):
    permission_classes = [IsAuthenticated]
    parser_classes = [JSONParser]

    def post(self, request):
        if request.user.role != "student":
            return Response(
                {"message": "Two-factor settings are only available for student accounts."},
                status=status.HTTP_403_FORBIDDEN,
            )
        serializer = SettingsTwoFactorResendSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            challenge = resend_two_factor_challenge(
                serializer.validated_data["challengeToken"],
                expected_purposes={"enable", "disable"},
                user_id=request.user.id,
            )
        except TwoFactorExpiredError as exc:
            return Response({"message": str(exc)}, status=status.HTTP_410_GONE)
        except EmailVerificationRateLimitError as exc:
            return Response(
                {"message": str(exc), "retryAfterSeconds": exc.retry_after_seconds},
                status=status.HTTP_429_TOO_MANY_REQUESTS,
            )
        except EmailVerificationConfigurationError as exc:
            return Response({"message": str(exc)}, status=status.HTTP_503_SERVICE_UNAVAILABLE)
        except EmailVerificationDeliveryError as exc:
            return Response({"message": str(exc)}, status=status.HTTP_502_BAD_GATEWAY)
        return Response(challenge)


class SettingsTwoFactorVerifyView(APIView):
    permission_classes = [IsAuthenticated]
    parser_classes = [JSONParser]

    def post(self, request):
        if request.user.role != "student":
            return Response(
                {"message": "Two-factor settings are only available for student accounts."},
                status=status.HTTP_403_FORBIDDEN,
            )
        serializer = SettingsTwoFactorVerifySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            challenge, user = verify_two_factor_challenge(
                serializer.validated_data["challengeToken"],
                serializer.validated_data["code"],
                expected_purposes={"enable", "disable"},
                user_id=request.user.id,
            )
        except TwoFactorExpiredError as exc:
            return Response({"message": str(exc)}, status=status.HTTP_410_GONE)
        except TwoFactorInvalidCodeError as exc:
            return Response({"message": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

        now = datetime.now(timezone.utc)
        purpose = challenge["purpose"]
        users = collection("users")
        if purpose == "enable":
            users.update_one(
                {"_id": user["_id"]},
                {"$set": {"twoFactorEnabled": True, "twoFactorEnabledAt": now}},
            )
            updated_user = {**user, "twoFactorEnabled": True, "twoFactorEnabledAt": now}
            message = "Email two-factor authentication is now enabled."
        else:
            users.update_one(
                {"_id": user["_id"]},
                {"$set": {"twoFactorEnabled": False}, "$unset": {"twoFactorEnabledAt": ""}},
            )
            updated_user = {**user, "twoFactorEnabled": False}
            updated_user.pop("twoFactorEnabledAt", None)
            message = "Email two-factor authentication has been disabled."

        return Response({
            "message": message,
            "account": _settings_account(updated_user, _college_name_for_user(updated_user)),
        })


class SettingsTwoFactorCancelView(APIView):
    permission_classes = [IsAuthenticated]
    parser_classes = [JSONParser]

    def post(self, request):
        if request.user.role != "student":
            return Response(
                {"message": "Two-factor settings are only available for student accounts."},
                status=status.HTTP_403_FORBIDDEN,
            )
        serializer = SettingsTwoFactorResendSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            cancel_two_factor_challenge(
                serializer.validated_data["challengeToken"],
                expected_purposes={"enable", "disable"},
                user_id=request.user.id,
            )
        except TwoFactorExpiredError as exc:
            return Response({"message": str(exc)}, status=status.HTTP_410_GONE)
        return Response({"cancelled": True})


class SettingsDataExportView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        user = _find_user(request.user.id)
        if user is None:
            return Response({"message": "Account could not be found."}, status=status.HTTP_404_NOT_FOUND)
        profile = collection("student_profiles").find_one({"studentId": request.user.id})
        payload = {
            "exportedAt": datetime.now(timezone.utc).isoformat(),
            "account": _settings_account(user, _college_name_for_user(user)),
            "profile": serialize_document(profile) if profile else None,
        }
        response = HttpResponse(
            json.dumps(payload, indent=2, default=str),
            content_type="application/json",
        )
        response["Content-Disposition"] = 'attachment; filename="lms-account-data.json"'
        return response


class SettingsAccountDeleteView(APIView):
    permission_classes = [IsAuthenticated]
    parser_classes = [JSONParser]

    def delete(self, request):
        if request.user.role != "student":
            return Response(
                {"message": "Administrator accounts cannot be deleted from this page."},
                status=status.HTTP_403_FORBIDDEN,
            )
        serializer = SettingsDeleteAccountSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        if serializer.validated_data["confirmText"].strip().upper() != "DELETE":
            return Response(
                {"message": "Type DELETE to confirm permanent account removal."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        user = _find_user(request.user.id)
        if user is None:
            return Response({"message": "Account could not be found."}, status=status.HTTP_404_NOT_FOUND)
        if user.get("password_hash"):
            password = serializer.validated_data.get("password") or ""
            if not password or not check_password(password, user["password_hash"]):
                return Response(
                    {"message": "Your current password is incorrect."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
        collection("users").delete_one({"_id": user["_id"]})
        collection("student_profiles").delete_one({"studentId": str(user["_id"])})
        return Response({"message": "Your account has been permanently deleted."})
