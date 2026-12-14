"""School document uploads.

Uploaded PDFs are stored in MinIO at schools/<school_id>/documents/<uuid>/v1.pdf.
Listing, deleting and the AI index still use the files on disk in
RAG_DATA_DIR/<school_id>/.
"""

import json
import uuid
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import Request, urlopen

from django.conf import settings
from django.utils.text import get_valid_filename
from rest_framework import status
from rest_framework.decorators import api_view
from rest_framework.response import Response
from minio.error import MinioException, S3Error
from urllib3.exceptions import HTTPError as MinioConnectionError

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


def create_minio_client():
    """Create a MinIO client using the configured settings."""
    from minio import Minio

    return Minio(
        endpoint=settings.MINIO_ENDPOINT,
        access_key=settings.MINIO_ACCESS_KEY,
        secret_key=settings.MINIO_SECRET_KEY,
        secure=settings.MINIO_SECURE,
        region=settings.MINIO_REGION,
    )


def create_minio_bucket_if_not_exists(client, bucket_name):
    """Create a MinIO bucket if it does not already exist."""
    if client.bucket_exists(bucket_name):
        return
    try:
        client.make_bucket(bucket_name)
    except S3Error as error:
        # Another request created it between the check and make_bucket.
        if error.code not in ("BucketAlreadyOwnedByYou", "BucketAlreadyExists"):
            raise


def build_object_name(school_id: int, document_id, version: int = 1) -> str:
    """Object name (path inside the bucket) for a school's document."""
    return f"schools/{school_id}/documents/{document_id}/v{version}.pdf"


def upload_pdf_to_minio(client, upload, school_id: int, safe_name: str, user_id: int) -> str:
    """Upload one PDF to MinIO and return its object name."""
    object_name = build_object_name(school_id, uuid.uuid4())
    upload.seek(0)
    client.put_object(
        settings.MINIO_BUCKET,
        object_name,
        data=upload,
        length=upload.size,
        content_type="application/pdf",
        metadata={
            # quote() keeps non-English file names safe in metadata
            "original-name": quote(safe_name),
            "school-id": str(school_id),
            "uploaded-by": str(user_id),
        },
    )
    return object_name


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

    try:
        minio_client = create_minio_client()
        create_minio_bucket_if_not_exists(minio_client, settings.MINIO_BUCKET)
    except (MinioException, MinioConnectionError):
        return Response(
            {"error": "File storage is unavailable. Please try again shortly."},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )

    results = []
    for upload in uploads:
        original = upload.name
        problem = _validate_pdf(upload)
        safe_name = get_valid_filename(Path(original).name)
        if not problem and not safe_name.lower().endswith(".pdf"):
            problem = "Invalid file name."
        if problem:
            results.append({"name": original, "ok": False, "error": problem})
            continue

        try:
            object_name = upload_pdf_to_minio(
                minio_client, upload, school_id, safe_name, request.user.id
            )
        except (MinioException, MinioConnectionError):
            results.append(
                {"name": original, "ok": False, "error": "Could not save the file to storage."}
            )
            continue

        results.append({"name": safe_name, "ok": True, "object_name": object_name})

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
