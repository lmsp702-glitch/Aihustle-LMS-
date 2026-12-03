from datetime import datetime, timezone
import logging

from bson import Binary, ObjectId
from django.http import HttpResponse
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError
from rest_framework import status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from authentication.permissions import IsMainAdmin
from core.mongodb import collection
from support.services import (
    COMPLAINT_STATUSES,
    EMAIL_SUPPORT_STATUSES,
    TICKET_CATEGORIES,
    TICKET_PRIORITIES,
    TICKET_STATUSES,
    SupportEmailError,
    SupportValidationError,
    attach_complaint_requesters,
    attach_ticket_requesters,
    configured_support_email,
    decode_attachment,
    ensure_support_indexes,
    find_user_profile,
    generate_complaint_id,
    generate_ticket_id,
    get_ticket_scope,
    id_candidates,
    is_valid_email_support_subject,
    is_valid_text,
    parse_object_id,
    send_email_support_message,
    send_email_support_reply,
    send_support_ticket_notification,
    serialize_complaint,
    serialize_ticket,
)


logger = logging.getLogger(__name__)


def _require_student(request):
    if getattr(request.user, "role", None) != "student":
        return Response(
            {"message": "Student access is required."},
            status=status.HTTP_403_FORBIDDEN,
        )
    return None


def _require_ticket_admin(request):
    if getattr(request.user, "role", None) not in {"main_admin", "college_admin"}:
        return None, Response(
            {"message": "Only authorized support administrators can perform this action."},
            status=status.HTTP_403_FORBIDDEN,
        )
    scope = get_ticket_scope(request.user)
    if scope is None:
        return None, Response(
            {"message": "You do not have permission to access support tickets."},
            status=status.HTTP_403_FORBIDDEN,
        )
    return scope, None


def _complaint_lookup_query(complaint_id, extra=None):
    oid = parse_object_id(complaint_id)
    id_filter = (
        {"$or": [{"_id": oid}, {"complaintId": str(complaint_id)}]}
        if oid is not None
        else {"complaintId": str(complaint_id)}
    )
    if extra:
        return {"$and": [id_filter, extra]}
    return id_filter


def _attachment_response(ticket, attachment_id):
    attachment = ticket.get("attachment") if isinstance(ticket, dict) else None
    if (
        not isinstance(attachment, dict)
        or str(attachment.get("id", "")) != str(attachment_id or "")
        or not attachment.get("data")
    ):
        return Response(
            {"message": "Attachment not found."},
            status=status.HTTP_404_NOT_FOUND,
        )
    raw_bytes = bytes(attachment["data"]) if isinstance(attachment["data"], (Binary, bytearray, memoryview)) else attachment["data"]
    response = HttpResponse(
        raw_bytes,
        content_type=attachment.get("contentType") or "application/octet-stream",
    )
    file_name = attachment.get("fileName") or "attachment"
    response["Content-Disposition"] = f'attachment; filename="{file_name}"'
    response["X-Content-Type-Options"] = "nosniff"
    return response


class SupportTicketListCreateView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        denied = _require_student(request)
        if denied:
            return denied
        data = request.data if isinstance(request.data, dict) else {}
        subject = data.get("subject")
        category = data.get("category")
        priority = data.get("priority")
        description = data.get("description")
        attachment_input = data.get("attachment")

        if not is_valid_text(subject, 3, 160):
            return Response(
                {"message": "Enter a subject between 3 and 160 characters."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if category not in TICKET_CATEGORIES:
            return Response(
                {"message": "Choose a valid support category."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if priority not in TICKET_PRIORITIES:
            return Response(
                {"message": "Choose a valid priority."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if not is_valid_text(description, 10, 10000):
            return Response(
                {"message": "Enter a description between 10 and 10,000 characters."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        try:
            attachment = decode_attachment(attachment_input)
        except SupportValidationError as exc:
            return Response({"message": str(exc)}, status=exc.status_code)

        profile = find_user_profile(request.user.id)
        if profile is None:
            return Response(
                {"message": "Student account not found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        ensure_support_indexes()
        now = datetime.now(timezone.utc)
        user_oid = parse_object_id(request.user.id) or request.user.id
        college_oid = parse_object_id(profile["collegeId"]) if profile["collegeId"] else None
        ticket = {
            "ticketId": generate_ticket_id(),
            "userId": user_oid,
            "userCollection": profile["userCollection"],
            "accountType": "college" if profile["studentType"] == "college" else "independent",
            **({"collegeId": college_oid} if college_oid is not None else {}),
            "subject": subject.strip(),
            "category": category,
            "priority": priority,
            "description": description.strip(),
            **({"attachment": attachment} if attachment is not None else {}),
            "status": "Open",
            "replies": [],
            "statusHistory": [
                {
                    "_id": ObjectId(),
                    "from": None,
                    "to": "Open",
                    "changedBy": user_oid,
                    "changedByRole": "student",
                    "createdAt": now,
                }
            ],
            "priorityHistory": [],
            "createdAt": now,
            "updatedAt": now,
        }
        try:
            result = collection("supporttickets").insert_one(ticket)
        except DuplicateKeyError:
            return Response(
                {"message": "A unique ticket ID could not be allocated. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        ticket["_id"] = result.inserted_id
        send_support_ticket_notification(
            student_email=profile["email"],
            full_name=profile["fullName"],
            ticket=ticket,
        )
        return Response(
            {"ticket": serialize_ticket(ticket)},
            status=status.HTTP_201_CREATED,
        )


class StudentSupportTicketListView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        denied = _require_student(request)
        if denied:
            return denied
        scope = get_ticket_scope(request.user)
        tickets = list(
            collection("supporttickets")
            .find(scope, {"attachment.data": 0})
            .sort([("updatedAt", -1), ("createdAt", -1)])
        )
        return Response({"tickets": [serialize_ticket(ticket) for ticket in tickets]})


class StudentSupportTicketDetailView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, ticket_id):
        denied = _require_student(request)
        if denied:
            return denied
        scope = get_ticket_scope(request.user)
        ticket = collection("supporttickets").find_one(
            {**scope, "ticketId": ticket_id},
            {"attachment.data": 0},
        )
        if ticket is None:
            return Response(
                {"message": "Support request not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        return Response({"ticket": serialize_ticket(ticket)})


class StudentSupportTicketReplyView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request, ticket_id):
        denied = _require_student(request)
        if denied:
            return denied
        message = request.data.get("message") if isinstance(request.data, dict) else None
        if not is_valid_text(message, 1, 5000):
            return Response(
                {"message": "Enter a reply of no more than 5,000 characters."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        scope = get_ticket_scope(request.user)
        tickets = collection("supporttickets")
        ticket = tickets.find_one({**scope, "ticketId": ticket_id}, {"attachment.data": 0})
        if ticket is None:
            return Response(
                {"message": "Support request not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        if ticket.get("status") not in {"Open", "Waiting for User"}:
            return Response(
                {
                    "message": (
                        "Replies are only available while a ticket is open or waiting "
                        "for your response."
                    )
                },
                status=status.HTTP_409_CONFLICT,
            )
        now = datetime.now(timezone.utc)
        user_oid = parse_object_id(request.user.id) or request.user.id
        reply_doc = {
            "_id": ObjectId(),
            "authorId": user_oid,
            "authorRole": "student",
            "message": message.strip(),
            "createdAt": now,
        }
        push_ops = {"replies": reply_doc}
        set_ops = {"updatedAt": now}
        if ticket.get("status") == "Waiting for User":
            set_ops["status"] = "In Progress"
            push_ops["statusHistory"] = {
                "_id": ObjectId(),
                "from": "Waiting for User",
                "to": "In Progress",
                "changedBy": user_oid,
                "changedByRole": "student",
                "createdAt": now,
            }
        updated = tickets.find_one_and_update(
            {"_id": ticket["_id"], **scope},
            {"$push": push_ops, "$set": set_ops},
            projection={"attachment.data": 0},
            return_document=ReturnDocument.AFTER,
        )
        return Response({"ticket": serialize_ticket(updated)})


class StudentSupportTicketAttachmentView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, ticket_id):
        denied = _require_student(request)
        if denied:
            return denied
        scope = get_ticket_scope(request.user)
        ticket = collection("supporttickets").find_one(
            {**scope, "ticketId": ticket_id}
        )
        if ticket is None:
            return Response(
                {"message": "Attachment not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        return _attachment_response(ticket, request.query_params.get("id"))


class AdminSupportHandlerListView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        scope, denied = _require_ticket_admin(request)
        if denied:
            return denied
        query = {"role": {"$in": ["main_admin", "college_admin"]}, "is_active": {"$ne": False}}
        if "collegeId" in scope:
            query["$or"] = [
                {"collegeId": scope["collegeId"]},
                {"college_id": scope["collegeId"]},
            ]
        handlers = collection("users").find(
            query,
            {"name": 1, "fullName": 1, "email": 1},
        )
        return Response(
            {
                "handlers": [
                    {
                        "id": str(item["_id"]),
                        "fullName": item.get("fullName") or item.get("name") or "Support administrator",
                        "email": item.get("email", ""),
                    }
                    for item in handlers
                ]
            }
        )


class AdminSupportTicketListView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        scope, denied = _require_ticket_admin(request)
        if denied:
            return denied
        query = dict(scope)
        for field, allowed in (
            ("status", TICKET_STATUSES),
            ("category", TICKET_CATEGORIES),
            ("priority", TICKET_PRIORITIES),
        ):
            value = request.query_params.get(field)
            if value is not None and value != "":
                if value not in allowed:
                    return Response(
                        {"message": f"Invalid {field} filter."},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                query[field] = value
        tickets = list(
            collection("supporttickets")
            .find(query, {"attachment.data": 0})
            .sort([("updatedAt", -1), ("createdAt", -1)])
        )
        return Response({"tickets": attach_ticket_requesters(tickets)})


class AdminSupportTicketDetailView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, ticket_id):
        scope, denied = _require_ticket_admin(request)
        if denied:
            return denied
        ticket = collection("supporttickets").find_one(
            {**scope, "ticketId": ticket_id},
            {"attachment.data": 0},
        )
        if ticket is None:
            return Response(
                {"message": "Support request not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        [serialized] = attach_ticket_requesters([ticket])
        return Response({"ticket": serialized})


class AdminSupportTicketReplyView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request, ticket_id):
        scope, denied = _require_ticket_admin(request)
        if denied:
            return denied
        message = request.data.get("message") if isinstance(request.data, dict) else None
        if not is_valid_text(message, 1, 5000):
            return Response(
                {"message": "Enter a reply of no more than 5,000 characters."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        tickets = collection("supporttickets")
        ticket = tickets.find_one({**scope, "ticketId": ticket_id}, {"attachment.data": 0})
        if ticket is None:
            return Response(
                {"message": "Support request not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        if ticket.get("status") in {"Resolved", "Closed"}:
            return Response(
                {"message": "This support request is closed to replies."},
                status=status.HTTP_409_CONFLICT,
            )
        now = datetime.now(timezone.utc)
        admin_oid = parse_object_id(request.user.id) or request.user.id
        previous_status = ticket.get("status")
        reply_doc = {
            "_id": ObjectId(),
            "authorId": admin_oid,
            "authorRole": "admin",
            "message": message.strip(),
            "createdAt": now,
        }
        status_entry = {
            "_id": ObjectId(),
            "from": previous_status,
            "to": "Waiting for User",
            "changedBy": admin_oid,
            "changedByRole": "admin",
            "createdAt": now,
        }
        updated = tickets.find_one_and_update(
            {"_id": ticket["_id"], **scope},
            {
                "$push": {"replies": reply_doc, "statusHistory": status_entry},
                "$set": {"status": "Waiting for User", "updatedAt": now},
            },
            projection={"attachment.data": 0},
            return_document=ReturnDocument.AFTER,
        )
        return Response({"ticket": serialize_ticket(updated)})


class AdminSupportTicketStatusView(APIView):
    permission_classes = [IsAuthenticated]

    def patch(self, request, ticket_id):
        scope, denied = _require_ticket_admin(request)
        if denied:
            return denied
        next_status = request.data.get("status") if isinstance(request.data, dict) else None
        if next_status not in TICKET_STATUSES:
            return Response(
                {"message": "Choose a valid ticket status."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        tickets = collection("supporttickets")
        ticket = tickets.find_one({**scope, "ticketId": ticket_id}, {"attachment.data": 0})
        if ticket is None:
            return Response(
                {"message": "Support request not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        if ticket.get("status") != next_status:
            now = datetime.now(timezone.utc)
            admin_oid = parse_object_id(request.user.id) or request.user.id
            ticket = tickets.find_one_and_update(
                {"_id": ticket["_id"], **scope},
                {
                    "$set": {"status": next_status, "updatedAt": now},
                    "$push": {
                        "statusHistory": {
                            "_id": ObjectId(),
                            "from": ticket.get("status"),
                            "to": next_status,
                            "changedBy": admin_oid,
                            "changedByRole": "admin",
                            "createdAt": now,
                        }
                    },
                },
                projection={"attachment.data": 0},
                return_document=ReturnDocument.AFTER,
            )
        return Response({"ticket": serialize_ticket(ticket)})


class AdminSupportTicketPriorityView(APIView):
    permission_classes = [IsAuthenticated]

    def patch(self, request, ticket_id):
        scope, denied = _require_ticket_admin(request)
        if denied:
            return denied
        next_priority = request.data.get("priority") if isinstance(request.data, dict) else None
        if next_priority not in TICKET_PRIORITIES:
            return Response(
                {"message": "Choose a valid ticket priority."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        tickets = collection("supporttickets")
        ticket = tickets.find_one({**scope, "ticketId": ticket_id}, {"attachment.data": 0})
        if ticket is None:
            return Response(
                {"message": "Support request not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        if ticket.get("priority") != next_priority:
            now = datetime.now(timezone.utc)
            admin_oid = parse_object_id(request.user.id) or request.user.id
            ticket = tickets.find_one_and_update(
                {"_id": ticket["_id"], **scope},
                {
                    "$set": {"priority": next_priority, "updatedAt": now},
                    "$push": {
                        "priorityHistory": {
                            "_id": ObjectId(),
                            "from": ticket.get("priority"),
                            "to": next_priority,
                            "changedBy": admin_oid,
                            "changedByRole": "admin",
                            "createdAt": now,
                        }
                    },
                },
                projection={"attachment.data": 0},
                return_document=ReturnDocument.AFTER,
            )
        return Response({"ticket": serialize_ticket(ticket)})


class AdminSupportTicketAssignmentView(APIView):
    permission_classes = [IsAuthenticated]

    def patch(self, request, ticket_id):
        scope, denied = _require_ticket_admin(request)
        if denied:
            return denied
        assigned_to = request.data.get("assignedTo") if isinstance(request.data, dict) else None
        tickets = collection("supporttickets")
        ticket = tickets.find_one({**scope, "ticketId": ticket_id}, {"attachment.data": 0})
        if ticket is None:
            return Response(
                {"message": "Support request not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        now = datetime.now(timezone.utc)
        if assigned_to is None or assigned_to == "":
            updated = tickets.find_one_and_update(
                {"_id": ticket["_id"], **scope},
                {"$unset": {"assignedTo": ""}, "$set": {"updatedAt": now}},
                projection={"attachment.data": 0},
                return_document=ReturnDocument.AFTER,
            )
            return Response({"ticket": serialize_ticket(updated)})

        if not isinstance(assigned_to, str) or parse_object_id(assigned_to) is None:
            return Response(
                {"message": "Choose a valid support handler."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        handler = collection("users").find_one(
            {
                "_id": parse_object_id(assigned_to),
                "role": {"$in": ["main_admin", "college_admin"]},
                "is_active": {"$ne": False},
            },
            {"_id": 1, "collegeId": 1, "college_id": 1},
        )
        if handler is None:
            return Response(
                {"message": "The selected account is not an authorized support handler."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if "collegeId" in scope:
            handler_college = str(handler.get("collegeId") or handler.get("college_id") or "")
            if handler_college != str(getattr(request.user, "college_id", "")):
                return Response(
                    {"message": "You cannot assign tickets outside your college."},
                    status=status.HTTP_403_FORBIDDEN,
                )
        updated = tickets.find_one_and_update(
            {"_id": ticket["_id"], **scope},
            {"$set": {"assignedTo": handler["_id"], "updatedAt": now}},
            projection={"attachment.data": 0},
            return_document=ReturnDocument.AFTER,
        )
        return Response({"ticket": serialize_ticket(updated)})


class AdminSupportTicketAttachmentView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, ticket_id):
        scope, denied = _require_ticket_admin(request)
        if denied:
            return denied
        ticket = collection("supporttickets").find_one({**scope, "ticketId": ticket_id})
        if ticket is None:
            return Response(
                {"message": "Attachment not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        return _attachment_response(ticket, request.query_params.get("id"))


class ComplaintProfileView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        denied = _require_student(request)
        if denied:
            return denied
        profile = find_user_profile(request.user.id)
        if profile is None:
            return Response(
                {"message": "Student account not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        return Response(
            {
                "student": {
                    "fullName": profile["fullName"],
                    "email": profile["email"],
                    "studentType": profile["studentType"],
                    "studentId": profile["studentId"],
                    "collegeId": profile["collegeId"],
                },
                "supportEmail": configured_support_email(),
            }
        )


class ComplaintListCreateView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        denied = _require_student(request)
        if denied:
            return denied
        data = request.data if isinstance(request.data, dict) else {}
        subject = data.get("subject")
        category = data.get("category")
        description = data.get("description")

        if not is_valid_text(subject, 3, 160):
            return Response(
                {"message": "Enter a subject between 3 and 160 characters."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if category not in TICKET_CATEGORIES:
            return Response(
                {"message": "Choose a valid complaint category."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if not is_valid_text(description, 10, 10000):
            return Response(
                {"message": "Enter a description between 10 and 10,000 characters."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        profile = find_user_profile(request.user.id)
        if profile is None:
            return Response(
                {"message": "Student account not found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        ensure_support_indexes()
        now = datetime.now(timezone.utc)
        user_oid = parse_object_id(request.user.id) or request.user.id
        college_oid = parse_object_id(profile["collegeId"]) if profile["collegeId"] else None
        complaint = {
            "complaintId": generate_complaint_id(),
            "userId": user_oid,
            "userCollection": profile["userCollection"],
            "studentName": profile["fullName"] or "Student",
            "studentId": profile["studentId"] or profile["id"],
            "studentEmail": profile["email"],
            **({"collegeId": college_oid} if college_oid is not None else {}),
            "source": "Complaint",
            "priority": "Normal",
            "subject": subject.strip(),
            "category": category,
            "description": description.strip(),
            "status": "Unsolved",
            "replies": [],
            "statusHistory": [],
            "createdAt": now,
            "updatedAt": now,
        }
        try:
            result = collection("complaints").insert_one(complaint)
        except DuplicateKeyError:
            return Response(
                {"message": "A unique complaint ID could not be allocated. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        complaint["_id"] = result.inserted_id
        return Response(
            {"complaint": serialize_complaint(complaint, student=profile)},
            status=status.HTTP_201_CREATED,
        )


class EmailSupportView(APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request):
        denied = _require_student(request)
        if denied:
            return denied
        data = request.data if isinstance(request.data, dict) else {}
        subject = data.get("subject")
        message = data.get("message")

        if not is_valid_email_support_subject(subject):
            return Response(
                {"message": "Enter a subject between 3 and 160 characters."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if not is_valid_text(message, 10, 10000):
            return Response(
                {"message": "Enter a message between 10 and 10,000 characters."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        profile = find_user_profile(request.user.id)
        if profile is None:
            return Response(
                {"message": "Student account not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        if not is_valid_text(profile["fullName"], 1, 120) or not is_valid_text(profile["email"], 3, 254):
            return Response(
                {
                    "message": (
                        "Your student profile must have a name and email before "
                        "contacting support."
                    )
                },
                status=status.HTTP_409_CONFLICT,
            )

        ensure_support_indexes()
        now = datetime.now(timezone.utc)
        user_oid = parse_object_id(request.user.id) or request.user.id
        college_oid = parse_object_id(profile["collegeId"]) if profile["collegeId"] else None
        complaint = {
            "complaintId": generate_complaint_id(),
            "userId": user_oid,
            "userCollection": profile["userCollection"],
            "studentName": profile["fullName"],
            "studentId": profile["studentId"] or profile["id"],
            "studentEmail": profile["email"],
            **({"collegeId": college_oid} if college_oid is not None else {}),
            "source": "Email Support",
            "priority": "Normal",
            "subject": subject.strip(),
            "category": "Email Support",
            "description": message.strip(),
            "status": "Unsolved",
            "replies": [],
            "statusHistory": [],
            "createdAt": now,
            "updatedAt": now,
        }
        try:
            result = collection("complaints").insert_one(complaint)
        except DuplicateKeyError:
            return Response(
                {"message": "A unique complaint ID could not be allocated. Please try again."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )
        complaint["_id"] = result.inserted_id

        email_sent = True
        notification_message = None
        try:
            send_email_support_message(
                student_email=profile["email"],
                full_name=profile["fullName"],
                subject=complaint["subject"],
                message=complaint["description"],
                complaint_id=complaint["complaintId"],
            )
        except SupportEmailError as exc:
            email_sent = False
            logger.warning("Email support delivery failed: %s", exc)
            notification_message = (
                f"Your message was saved as {complaint['complaintId']}, but its email "
                "notification could not be sent. Support can still review it; please do "
                "not resubmit."
            )

        payload = {
            "complaint": serialize_complaint(complaint, student=profile),
            "emailSent": email_sent,
            "supportEmail": configured_support_email(),
        }
        if notification_message:
            payload["message"] = notification_message
        return Response(payload, status=status.HTTP_201_CREATED)


class StudentComplaintListView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        denied = _require_student(request)
        if denied:
            return denied
        complaints = list(
            collection("complaints")
            .find({"userId": {"$in": id_candidates(request.user.id)}})
            .sort([("createdAt", -1)])
        )
        return Response({"complaints": [serialize_complaint(item) for item in complaints]})


class StudentComplaintDetailView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request, complaint_id):
        denied = _require_student(request)
        if denied:
            return denied
        query = _complaint_lookup_query(
            complaint_id,
            extra={"userId": {"$in": id_candidates(request.user.id)}},
        )
        complaint = collection("complaints").find_one(query)
        if complaint is None:
            return Response(
                {"message": "Complaint not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        return Response({"complaint": serialize_complaint(complaint)})


class AdminComplaintListView(APIView):
    permission_classes = [IsAuthenticated, IsMainAdmin]

    def get(self, request):
        complaints = list(
            collection("complaints").find({}).sort([("createdAt", -1)])
        )
        return Response({"complaints": attach_complaint_requesters(complaints)})


class AdminComplaintDetailView(APIView):
    permission_classes = [IsAuthenticated, IsMainAdmin]

    def get(self, request, complaint_id):
        complaint = collection("complaints").find_one(_complaint_lookup_query(complaint_id))
        if complaint is None:
            return Response(
                {"message": "Complaint not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        [serialized] = attach_complaint_requesters([complaint])
        return Response({"complaint": serialized})


class AdminComplaintReplyView(APIView):
    permission_classes = [IsAuthenticated, IsMainAdmin]

    def post(self, request, complaint_id):
        message = request.data.get("message") if isinstance(request.data, dict) else None
        if not is_valid_text(message, 1, 5000):
            return Response(
                {"message": "Enter a reply of no more than 5,000 characters."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        complaints = collection("complaints")
        complaint = complaints.find_one(_complaint_lookup_query(complaint_id))
        if complaint is None:
            return Response(
                {"message": "Complaint not found."},
                status=status.HTTP_404_NOT_FOUND,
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
        updated = complaints.find_one_and_update(
            {"_id": complaint["_id"]},
            {"$push": {"replies": reply_doc}, "$set": {"updatedAt": now}},
            return_document=ReturnDocument.AFTER,
        )
        [serialized] = attach_complaint_requesters([updated])
        payload = {"complaint": serialized}
        if updated.get("source") == "Email Support":
            email_sent = True
            try:
                send_email_support_reply(
                    student_email=serialized["requester"]["email"],
                    full_name=serialized["requester"]["fullName"],
                    subject=updated.get("subject", ""),
                    message=reply_doc["message"],
                )
            except SupportEmailError as exc:
                email_sent = False
                logger.warning("Email support reply delivery failed: %s", exc)
                payload["message"] = (
                    "The reply was saved, but its email could not be delivered. "
                    "The saved reply is visible here."
                )
            payload["emailSent"] = email_sent
        return Response(payload)


class AdminComplaintStatusView(APIView):
    permission_classes = [IsAuthenticated, IsMainAdmin]

    def patch(self, request, complaint_id):
        next_status = request.data.get("status") if isinstance(request.data, dict) else None
        complaints = collection("complaints")
        complaint = complaints.find_one(_complaint_lookup_query(complaint_id))
        if complaint is None:
            return Response(
                {"message": "Complaint not found."},
                status=status.HTTP_404_NOT_FOUND,
            )
        if next_status not in COMPLAINT_STATUSES or (
            complaint.get("source") == "Email Support"
            and next_status not in EMAIL_SUPPORT_STATUSES
        ):
            return Response(
                {"message": "Choose Solved or Unsolved."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        if complaint.get("status") != next_status:
            now = datetime.now(timezone.utc)
            admin_oid = parse_object_id(request.user.id) or request.user.id
            complaint = complaints.find_one_and_update(
                {"_id": complaint["_id"]},
                {
                    "$set": {"status": next_status, "updatedAt": now},
                    "$push": {
                        "statusHistory": {
                            "_id": ObjectId(),
                            "from": complaint.get("status"),
                            "to": next_status,
                            "changedBy": admin_oid,
                            "createdAt": now,
                        }
                    },
                },
                return_document=ReturnDocument.AFTER,
            )
        [serialized] = attach_complaint_requesters([complaint])
        return Response({"complaint": serialized})
