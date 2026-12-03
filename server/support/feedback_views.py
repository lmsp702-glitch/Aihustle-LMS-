from datetime import datetime, timezone

from bson import ObjectId
from pymongo import ReturnDocument
from rest_framework import status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from authentication.permissions import IsMainAdmin
from core.mongodb import collection
from support.services import (
    find_user_profile,
    id_candidates,
    is_valid_text,
    load_users_by_ids,
    parse_object_id,
    serialize_value,
)


def _serialize_feedback(record, student=None):
    result = serialize_value(dict(record))
    if "_id" in result:
        result.setdefault("id", result["_id"])
    user_id = str(result.get("userId", ""))
    student_record = student or {}
    result["requester"] = {
        "id": user_id,
        "studentId": (
            student_record.get("studentId")
            or student_record.get("student_id")
            or user_id
        ),
        "fullName": (
            student_record.get("fullName")
            or student_record.get("full_name")
            or student_record.get("name")
            or "Student"
        ),
        "email": student_record.get("email") or "Email unavailable",
    }
    return result


def _attach_feedback_requesters(records):
    users_by_id = load_users_by_ids([item.get("userId") for item in records])
    return [
        _serialize_feedback(item, student=users_by_id.get(str(item.get("userId", ""))))
        for item in records
    ]


def _ensure_feedback_indexes():
    feedback = collection("feedback")
    feedback.create_index([("createdAt", -1)], name="feedback_created_idx")
    feedback.create_index([("userId", 1), ("createdAt", -1)], name="feedback_user_idx")


class StudentFeedbackListCreateView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        if getattr(request.user, "role", None) != "student":
            return Response(
                {"message": "Student access is required."},
                status=status.HTTP_403_FORBIDDEN,
            )
        message = request.data.get("message") if isinstance(request.data, dict) else None
        if not is_valid_text(message, 1, 5000):
            return Response(
                {"message": "Enter feedback of no more than 5,000 characters."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        profile = find_user_profile(request.user.id)
        if profile is None:
            return Response(
                {"message": "Student account not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        _ensure_feedback_indexes()
        now = datetime.now(timezone.utc)
        user_oid = parse_object_id(request.user.id) or request.user.id
        record = {
            "userId": user_oid,
            "userCollection": profile["userCollection"],
            "message": message.strip(),
            "replies": [],
            "createdAt": now,
            "updatedAt": now,
        }
        result = collection("feedback").insert_one(record)
        record["_id"] = result.inserted_id
        return Response(
            {"feedback": _serialize_feedback(record, student=profile)},
            status=status.HTTP_201_CREATED,
        )


class StudentFeedbackMineView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        if getattr(request.user, "role", None) != "student":
            return Response(
                {"message": "Student access is required."},
                status=status.HTTP_403_FORBIDDEN,
            )
        records = list(
            collection("feedback")
            .find({"userId": {"$in": id_candidates(request.user.id)}})
            .sort([("createdAt", -1)])
        )
        return Response({"feedback": [_serialize_feedback(item) for item in records]})


class AdminFeedbackListView(APIView):
    permission_classes = [IsAuthenticated, IsMainAdmin]

    def get(self, request):
        records = list(collection("feedback").find({}).sort([("createdAt", -1)]))
        serialized = _attach_feedback_requesters(records)
        search = str(request.query_params.get("search", "")).strip().lower()
        if search:
            serialized = [
                item
                for item in serialized
                if any(
                    search in str(value or "").lower()
                    for value in (
                        item.get("requester", {}).get("fullName"),
                        item.get("requester", {}).get("id"),
                        item.get("requester", {}).get("studentId"),
                        item.get("requester", {}).get("email"),
                        item.get("message"),
                    )
                )
            ]
        return Response({"feedback": serialized})


class AdminFeedbackReplyView(APIView):
    permission_classes = [IsAuthenticated, IsMainAdmin]

    def post(self, request, feedback_id):
        oid = parse_object_id(feedback_id)
        if oid is None:
            return Response(
                {"message": "Select valid feedback."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        message = request.data.get("message") if isinstance(request.data, dict) else None
        if not is_valid_text(message, 1, 5000):
            return Response(
                {"message": "Enter a reply of no more than 5,000 characters."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        now = datetime.now(timezone.utc)
        admin_oid = parse_object_id(request.user.id) or request.user.id
        reply_doc = {
            "_id": ObjectId(),
            "authorId": admin_oid,
            "authorRole": "main_admin",
            "message": message.strip(),
            "createdAt": now,
        }
        updated = collection("feedback").find_one_and_update(
            {"_id": oid},
            {"$push": {"replies": reply_doc}, "$set": {"updatedAt": now}},
            return_document=ReturnDocument.AFTER,
        )
        if updated is None:
            return Response(
                {"message": "Feedback not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        [serialized] = _attach_feedback_requesters([updated])
        return Response({"feedback": serialized})
