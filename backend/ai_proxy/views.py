import json
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from django.conf import settings
from rest_framework import status
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def chat(request):
    message = request.data.get("message")
    if not isinstance(message, str) or not message.strip():
        return Response(
            {"error": "A message is required."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    user = request.user
    if user.role != "student":
        return Response(
            {"error": "AI chat is currently available to students only."},
            status=status.HTTP_403_FORBIDDEN,
        )
    if user.school_id is None:
        return Response(
            {"error": "Your account is not linked to a school."},
            status=status.HTTP_403_FORBIDDEN,
        )
    if not settings.AI_ENGINE_API_KEY:
        return Response(
            {"error": "AI chat is not configured on the server."},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )

    payload = json.dumps(
        {
            "school_id": user.school_id,
            "user_id": user.id,
            "role": user.role,
            "message": message.strip(),
        }
    ).encode("utf-8")
    upstream_request = Request(
        f"{settings.AI_ENGINE_URL}/chat",
        data=payload,
        headers={
            "Content-Type": "application/json",
            "X-Internal-API-Key": settings.AI_ENGINE_API_KEY,
        },
        method="POST",
    )

    try:
        with urlopen(upstream_request, timeout=settings.AI_ENGINE_TIMEOUT_SECONDS) as response:
            result = json.loads(response.read())
            return Response(result, status=response.status)
    except HTTPError as error:
        try:
            result = json.loads(error.read())
        except (json.JSONDecodeError, UnicodeDecodeError):
            result = {"error": "The AI Engine returned an invalid response."}
        return Response(result, status=error.code)
    except (URLError, TimeoutError):
        return Response(
            {"error": "The AI Engine is unavailable. Please try again shortly."},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )
