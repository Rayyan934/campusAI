"""School document uploads.

Upload flow (presigned):
1. POST /api/documents/ with the file's details and metadata. Django checks the
   user may upload and the file is a PDF, saves a Document (status
   "pending_upload") and returns a presigned URL.
2. The browser PUTs the PDF directly to MinIO with that URL, at
   schools/<school_id>/documents/<document_id>/v1.pdf.
Listing, deleting and the AI index still use the files on disk in
RAG_DATA_DIR/<school_id>/.
"""

import json
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from django.conf import settings
from django.db import IntegrityError
from rest_framework import status
from rest_framework.decorators import api_view
from rest_framework.response import Response
from minio.error import MinioException, S3Error
from urllib3.exceptions import HTTPError as MinioConnectionError

from schools.models import School

from .models import Document
from .serializers import DocumentUploadRequestSerializer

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


def create_minio_presign_client():
    """MinIO client used only to sign URLs for the browser.

    Signing happens locally (no network call, because region is set), so this
    client may point at an address Django itself cannot reach, like localhost:9000
    from inside Docker.
    """
    from minio import Minio

    return Minio(
        endpoint=settings.MINIO_PUBLIC_ENDPOINT,
        access_key=settings.MINIO_ACCESS_KEY,
        secret_key=settings.MINIO_SECRET_KEY,
        secure=settings.MINIO_PUBLIC_SECURE,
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


@api_view(["GET", "POST"])
def documents(request):
    school_id, error = _resolve_school_id(request)
    if error:
        return error

    if request.method == "GET":
        return Response({"school_id": school_id, "documents": _list_pdfs(school_id)})

    # 1. Is this a PDF, and is the metadata valid? (The file itself is not sent here.)
    serializer = DocumentUploadRequestSerializer(data=request.data)
    if not serializer.is_valid():
        errors = serializer.errors
        first_error = next(iter(errors.values()))[0]
        return Response(
            {"error": str(first_error), "errors": errors},
            status=status.HTTP_400_BAD_REQUEST,
        )
    data = serializer.validated_data

    # 2. Is this admin allowed to upload for this school? (Role and school were
    #    checked by _resolve_school_id; the school must also be active.)
    if not School.objects.filter(id=school_id, is_active=True).exists():
        return Response(
            {"error": "This school is not active, so documents cannot be uploaded."},
            status=status.HTTP_403_FORBIDDEN,
        )

    # 3. Catch duplicates early when the browser sent the file's sha256.
    if data["sha256"]:
        existing = Document.objects.filter(
            school_id=school_id, sha256=data["sha256"], deleted_at__isnull=True
        ).first()
        if existing:
            return Response(
                {"error": f'This PDF was already uploaded as "{existing.title}".'},
                status=status.HTTP_409_CONFLICT,
            )

    # 4. Make sure the bucket exists (Django talks to MinIO for this).
    try:
        create_minio_bucket_if_not_exists(create_minio_client(), settings.MINIO_BUCKET)
    except (MinioException, MinioConnectionError):
        return Response(
            {"error": "File storage is unavailable. Please try again shortly."},
            status=status.HTTP_503_SERVICE_UNAVAILABLE,
        )

    # 5. Save the file's info (not the file) as a Document waiting for its upload.
    document_id = uuid.uuid4()
    object_name = build_object_name(school_id, document_id)
    try:
        document = Document.objects.create(
            id=document_id,
            school_id=school_id,
            title=data["title"],
            doc_type=data["doc_type"],
            audience=data["audience"],
            class_level=data.get("class_level"),
            subject=data["subject"],
            chapter=data["chapter"],
            board=data["board"],
            language=data["language"],
            academic_year=data["academic_year"],
            storage_key=object_name,
            original_name=data["file_name"],
            file_size=data["file_size"],
            sha256=data["sha256"],
            status=Document.Status.PENDING_UPLOAD,
            uploaded_by=request.user,
        )
    except IntegrityError:
        # Same file registered at the same moment by another request.
        return Response(
            {"error": "This PDF was already uploaded."},
            status=status.HTTP_409_CONFLICT,
        )

    # 6. Presigned URL the browser uses to PUT the PDF straight into MinIO.
    expires_in = settings.MINIO_UPLOAD_URL_EXPIRY_SECONDS
    upload_url = create_minio_presign_client().presigned_put_object(
        settings.MINIO_BUCKET,
        object_name,
        expires=timedelta(seconds=expires_in),
    )

    return Response(
        {
            "document_id": str(document.id),
            "status": document.status,
            "upload_url": upload_url,
            "upload_method": "PUT",
            "upload_headers": {"Content-Type": "application/pdf"},
            "expires_in": expires_in,
        },
        status=status.HTTP_201_CREATED,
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
