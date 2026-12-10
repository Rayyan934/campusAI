"""School document uploads.

Basic version: PDFs are stored on disk in RAG_DATA_DIR/<school_id>/, the
folder the AI Engine builds its search index from. After uploading or
deleting files, the index is rebuilt through the AI Engine.
"""

import json
import os
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from django.conf import settings
from django.utils.text import get_valid_filename
from rest_framework import status
from rest_framework.decorators import api_view
from rest_framework.response import Response

from schools.models import School

SCHOOL_ADMIN_ROLES = {"principal", "office"}
ALLOWED_ROLES = SCHOOL_ADMIN_ROLES | {"company_admin"}


def _resolve_school_id(request):
    """Return (school_id, None) or (None, error Response).

    School admins always act on their own school. A company admin chooses
    the school with a `school_id` query parameter or form field.
    """
    user = request.user
    if user.role not in ALLOWED_ROLES:
        return None, Response(
            {"error": "Only school admins can manage documents."},
            status=status.HTTP_403_FORBIDDEN,
        )

    if user.role == "company_admin":
        raw = request.query_params.get("school_id") or request.data.get("school_id")
        try:
            school_id = int(raw)
        except (TypeError, ValueError):
            return None, Response(
                {"error": "Choose a school."}, status=status.HTTP_400_BAD_REQUEST
            )
        if not School.objects.filter(id=school_id).exists():
            return None, Response(
                {"error": "School not found."}, status=status.HTTP_404_NOT_FOUND
            )
        return school_id, None

    if user.school_id is None:
        return None, Response(
            {"error": "Your account is not linked to a school."},
            status=status.HTTP_403_FORBIDDEN,
        )
    return user.school_id, None


def _school_dir(school_id: int) -> Path:
    return Path(settings.RAG_DATA_DIR) / str(school_id)


def _list_pdfs(school_id: int):
    folder = _school_dir(school_id)
    if not folder.exists():
        return []
    files = []
    for path in sorted(folder.glob("*.pdf"), key=lambda p: p.name.lower()):
        stat = path.stat()
        files.append(
            {
                "name": path.name,
                "size": stat.st_size,
                "modified_at": datetime.fromtimestamp(
                    stat.st_mtime, tz=timezone.utc
                ).isoformat(),
            }
        )
    return files


def _validate_pdf(upload) -> str | None:
    """Return an error message, or None if the file is acceptable."""
    if not upload.name.lower().endswith(".pdf"):
        return "Only PDF files are allowed."
    if upload.size > settings.MAX_UPLOAD_MB * 1024 * 1024:
        return f"File is larger than {settings.MAX_UPLOAD_MB} MB."
    header = upload.read(5)
    upload.seek(0)
    if header != b"%PDF-":
        return "File is not a valid PDF."
    return None


@api_view(["GET", "POST"])
def documents(request):
    school_id, error = _resolve_school_id(request)
    if error:
        return error

    if request.method == "GET":
        return Response({"school_id": school_id, "documents": _list_pdfs(school_id)})

    uploads = request.FILES.getlist("files")
    if not uploads:
        return Response(
            {"error": "Choose at least one PDF to upload."},
            status=status.HTTP_400_BAD_REQUEST,
        )

    folder = _school_dir(school_id)
    folder.mkdir(parents=True, exist_ok=True)

    results = []
    for upload in uploads:
        original = upload.name
        problem = _validate_pdf(upload)
        safe_name = get_valid_filename(Path(original).name)
        if not problem and not safe_name.lower().endswith(".pdf"):
            problem = "Invalid file name."
        target = folder / safe_name
        if not problem and target.exists():
            problem = "A file with this name already exists. Delete it first to replace it."
        if problem:
            results.append({"name": original, "ok": False, "error": problem})
            continue

        # Write to a temporary name first so a half-written file is never indexed.
        tmp = folder / f".{safe_name}.uploading"
        with open(tmp, "wb") as out:
            for chunk in upload.chunks():
                out.write(chunk)
        os.replace(tmp, target)
        results.append({"name": safe_name, "ok": True})

    uploaded = sum(1 for r in results if r["ok"])
    return Response(
        {
            "school_id": school_id,
            "uploaded": uploaded,
            "results": results,
            "documents": _list_pdfs(school_id),
        },
        status=status.HTTP_201_CREATED if uploaded else status.HTTP_400_BAD_REQUEST,
    )


@api_view(["DELETE"])
def delete_document(request, filename):
    school_id, error = _resolve_school_id(request)
    if error:
        return error

    # Only plain file names inside the school's folder are accepted.
    if Path(filename).name != filename or not filename.lower().endswith(".pdf"):
        return Response({"error": "Invalid file name."}, status=status.HTTP_400_BAD_REQUEST)

    target = _school_dir(school_id) / filename
    if not target.is_file():
        return Response({"error": "File not found."}, status=status.HTTP_404_NOT_FOUND)

    target.unlink()
    return Response({"deleted": filename, "documents": _list_pdfs(school_id)})


def _call_ai_engine(method: str, path: str):
    if not settings.AI_ENGINE_API_KEY:
        return Response(
            {"error": "The AI Engine is not configured on the server."},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )
    upstream = Request(
        f"{settings.AI_ENGINE_URL}{path}",
        headers={"X-Internal-API-Key": settings.AI_ENGINE_API_KEY},
        method=method,
    )
    try:
        with urlopen(upstream, timeout=30) as response:
            return Response(json.loads(response.read()), status=response.status)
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


@api_view(["POST"])
def rebuild_index(request):
    school_id, error = _resolve_school_id(request)
    if error:
        return error
    return _call_ai_engine("POST", f"/index/{school_id}/rebuild")


@api_view(["GET"])
def index_status(request):
    school_id, error = _resolve_school_id(request)
    if error:
        return error
    return _call_ai_engine("GET", f"/index/{school_id}/status")
