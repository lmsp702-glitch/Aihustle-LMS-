import hashlib
from datetime import datetime, timezone

from bson import ObjectId
from pymongo.errors import DuplicateKeyError

from core.mongodb import collection


def create_main_admin_notification(
    *,
    event_key,
    notification_type,
    title,
    message,
    metadata=None,
):
    key = str(event_key or "").strip()
    if not key or len(key) > 300:
        raise ValueError("An administrator notification requires a valid event key.")
    if not isinstance(notification_type, str) or not notification_type.strip():
        raise ValueError("An administrator notification requires a type.")
    if not isinstance(title, str) or not title.strip() or len(title) > 160:
        raise ValueError("An administrator notification requires a title of at most 160 characters.")
    if not isinstance(message, str) or not message.strip() or len(message) > 1200:
        raise ValueError("An administrator notification requires a message of at most 1200 characters.")

    administrator = collection("users").find_one({"role": "main_admin"}, {"_id": 1})
    if administrator is None:
        return None
    administrator_id = administrator["_id"]
    identity = hashlib.sha256(
        f"main_admin:{administrator_id}:{key}".encode("utf-8")
    ).digest()[:12]
    notification_id = ObjectId(identity)
    notifications = collection("notifications")
    event_query = {
        "eventKey": key,
        "recipientRole": "main_admin",
        "recipientId": administrator_id,
    }
    existing = notifications.find_one(event_query)
    if existing is not None:
        return existing

    now = datetime.now(timezone.utc)
    notification = {
        "_id": notification_id,
        "recipientRole": "main_admin",
        "recipientId": administrator_id,
        "eventKey": key,
        "type": notification_type.strip(),
        "title": title.strip(),
        "message": message.strip(),
        "metadata": metadata or {},
        "isRead": False,
        "readAt": None,
        "deletedAt": None,
        "createdAt": now,
        "updatedAt": now,
    }
    try:
        notifications.update_one(
            {"_id": notification_id},
            {"$setOnInsert": notification},
            upsert=True,
        )
    except DuplicateKeyError:
        existing = notifications.find_one(event_query)
        if existing is None:
            raise
        return existing
    return notification
