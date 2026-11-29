import hashlib
from datetime import datetime, timezone

from bson import ObjectId
from bson.errors import InvalidId
from pymongo.errors import DuplicateKeyError

from core.mongodb import collection


def create_student_notification(
    *,
    recipient_id,
    event_key,
    notification_type,
    title,
    message,
    link=None,
    metadata=None,
):
    recipient = str(recipient_id or "").strip()
    key = str(event_key or "").strip()
    if not recipient or not key or len(key) > 300:
        raise ValueError("A student notification requires a recipient and a valid event key.")
    if not isinstance(notification_type, str) or not notification_type.strip():
        raise ValueError("A student notification requires a type.")
    if not isinstance(title, str) or not title.strip() or len(title) > 160:
        raise ValueError("A student notification requires a title of at most 160 characters.")
    if not isinstance(message, str) or not message.strip() or len(message) > 1200:
        raise ValueError("A student notification requires a message of at most 1200 characters.")
    if link is not None and (not isinstance(link, str) or len(link) > 300):
        raise ValueError("A student notification link must be a string of at most 300 characters.")

    identity = hashlib.sha256(f"student:{recipient}:{key}".encode("utf-8")).digest()[:12]
    notification_id = ObjectId(identity)
    try:
        recipient_value = ObjectId(recipient)
    except (InvalidId, TypeError):
        recipient_value = recipient
    recipient_values = [recipient_value, recipient]

    now = datetime.now(timezone.utc)
    notification = {
        "_id": notification_id,
        "recipientRole": "student",
        "recipientId": recipient_value,
        "eventKey": key,
        "type": notification_type.strip(),
        "title": title.strip(),
        "message": message.strip(),
        "link": link,
        "metadata": metadata or {},
        "isRead": False,
        "readAt": None,
        "deletedAt": None,
        "createdAt": now,
        "updatedAt": now,
    }
    notifications = collection("notifications")
    event_query = {
        "eventKey": key,
        "recipientRole": "student",
        "recipientId": {"$in": recipient_values},
    }
    existing = notifications.find_one(event_query)
    if existing is not None:
        return existing
    try:
        notifications.update_one(
            {"_id": notification_id},
            {"$setOnInsert": notification},
            upsert=True,
        )
    except DuplicateKeyError:
        existing = notifications.find_one({"_id": notification_id}) or notifications.find_one(event_query)
        if existing is None:
            raise
        return existing
    return notification
