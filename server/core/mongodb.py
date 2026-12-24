from functools import lru_cache
import logging
import re

from django.conf import settings
from pymongo import MongoClient
from pymongo.errors import (
    AutoReconnect,
    ConfigurationError,
    ConnectionFailure,
    NetworkTimeout,
    OperationFailure,
    PyMongoError,
    ServerSelectionTimeoutError,
)


logger = logging.getLogger(__name__)
_MONGO_URI_USERINFO_RE = re.compile(r"(mongodb(?:\+srv)?://)[^@\s]+@")


def redact_mongo_secrets(text):
    cleaned = str(text or "").strip()
    configured_uri = getattr(settings, "MONGODB_URI", "")
    if configured_uri:
        cleaned = cleaned.replace(configured_uri, "[redacted]")
    return _MONGO_URI_USERINFO_RE.sub(r"\1[redacted]@", cleaned)


def _is_mongo_auth_error(exc):
    if not isinstance(exc, OperationFailure):
        return False
    if getattr(exc, "code", None) in {18, 8000}:
        return True
    message = str(exc).lower()
    return "bad auth" in message or "authentication failed" in message


def classify_mongo_error(exc):
    if isinstance(exc, RuntimeError):
        return "configuration"
    if _is_mongo_auth_error(exc):
        return "authentication"
    if isinstance(exc, (ServerSelectionTimeoutError, NetworkTimeout, AutoReconnect, ConnectionFailure)):
        return "network"
    if isinstance(exc, ConfigurationError):
        message = str(exc).lower()
        if any(token in message for token in ("nameserver", "dns", "srv")):
            return "network"
        return "configuration"
    if isinstance(exc, OperationFailure):
        return "operation"
    return "database"


def mongo_health_detail(exc):
    category = classify_mongo_error(exc)
    if category == "configuration":
        return "MongoDB is not configured."
    if category == "authentication":
        return "MongoDB Atlas authentication failed."
    if category == "network":
        return "MongoDB Atlas is unreachable."
    return "MongoDB service is unavailable."


def log_mongo_error(exc, *, context="request"):
    category = classify_mongo_error(exc)
    error_type = type(exc).__name__
    error_code = getattr(exc, "code", None)
    safe_detail = redact_mongo_secrets(str(exc)) or error_type
    code_label = error_code if isinstance(error_code, int) else "none"

    if category == "authentication":
        logger.error(
            "MongoDB authentication failed during %s (category=authentication, error_type=%s, code=%s): %s",
            context,
            error_type,
            code_label,
            safe_detail,
        )
    elif category == "network":
        logger.error(
            "MongoDB network/connectivity failure during %s (category=network, error_type=%s, code=%s): %s",
            context,
            error_type,
            code_label,
            safe_detail,
        )
    elif category == "configuration":
        logger.error(
            "MongoDB configuration error during %s (category=configuration, error_type=%s): %s",
            context,
            error_type,
            safe_detail,
        )
    else:
        logger.error(
            "MongoDB error during %s (category=%s, error_type=%s, code=%s): %s",
            context,
            category,
            error_type,
            code_label,
            safe_detail,
        )
    return category


@lru_cache(maxsize=1)
def get_mongo_client():
    if not settings.MONGODB_URI:
        raise RuntimeError("MONGODB_URI is not configured.")
    return MongoClient(
        settings.MONGODB_URI,
        appname="aihustle-lms-django",
        serverSelectionTimeoutMS=5000,
        connectTimeoutMS=5000,
    )


def get_database():
    return get_mongo_client()[settings.MONGODB_DATABASE]


def check_mongo_connection():
    get_database().command("ping")


def collection(name):
    return get_database()[name]
