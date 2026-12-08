from datetime import datetime, timezone

from drf_spectacular.utils import extend_schema
from rest_framework.generics import GenericAPIView
from rest_framework import status
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from authentication.approval import hustler_access_error
from core.mongo import parse_object_id, serialize_document
from core.mongodb import collection
from core.serializers import SubmissionSerializer


class SubmissionListView(GenericAPIView):
    serializer_class = SubmissionSerializer
    permission_classes = [IsAuthenticated]

    @extend_schema(
        operation_id="submissions_list",
        responses=SubmissionSerializer(many=True),
    )
    def get(self, request):
        approval_error = hustler_access_error(request.user)
        if approval_error:
            return Response({"detail": approval_error}, status=status.HTTP_403_FORBIDDEN)
        query = {} if request.user.role in {"main_admin", "college_admin"} else {
            "student_id": request.user.id
        }
        submissions = collection("submissions").find(query).limit(100)
        return Response([serialize_document(item) for item in submissions])

    def post(self, request):
        approval_error = hustler_access_error(request.user)
        if approval_error:
            return Response({"detail": approval_error}, status=status.HTTP_403_FORBIDDEN)
        protected_fields = {
            "status",
            "grade",
            "feedback",
            "marks",
            "marksObtained",
            "finalMarks",
            "reviewStatus",
            "reviewComment",
            "approvalStatus",
            "decision",
        }
        if request.user.role == "student" and protected_fields.intersection(request.data):
            return Response(
                {"detail": "Only a Main Admin can update assignment review status, marks, or feedback."},
                status=status.HTTP_403_FORBIDDEN,
            )
        serializer = SubmissionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        document = serializer.validated_data
        document["student_id"] = request.user.id
        document["status"] = "submitted"
        document["created_at"] = datetime.now(timezone.utc)
        result = collection("submissions").insert_one(document)
        document["_id"] = result.inserted_id
        return Response(serialize_document(document), status=status.HTTP_201_CREATED)


class SubmissionDetailView(GenericAPIView):
    serializer_class = SubmissionSerializer
    permission_classes = [IsAuthenticated]

    @extend_schema(
        operation_id="submissions_retrieve",
        responses=SubmissionSerializer,
    )
    def get(self, request, submission_id):
        approval_error = hustler_access_error(request.user)
        if approval_error:
            return Response({"detail": approval_error}, status=status.HTTP_403_FORBIDDEN)
        object_id = parse_object_id(submission_id)
        query = {"_id": object_id} if object_id else None
        if query is not None and request.user.role not in {"main_admin", "college_admin"}:
            query["student_id"] = request.user.id
        submission = collection("submissions").find_one(query) if query else None
        if submission is None:
            return Response({"detail": "Not found."}, status=404)
        return Response(serialize_document(submission))
