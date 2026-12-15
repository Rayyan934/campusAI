import re

from django.conf import settings
from rest_framework import serializers

from .models import Document

# Document types that belong to a class and subject: both are required for them.
ACADEMIC_DOC_TYPES = {
    Document.DocType.TEXTBOOK,
    Document.DocType.NOTES,
    Document.DocType.QUESTION_PAPER,
    Document.DocType.ANSWER_KEY,
}

# Same options as the upload form (frontend/app/dashboard/documents/UploadDocumentForm.tsx).
BOARD_CHOICES = ["CBSE", "ICSE", "STATE", "IB", "OTHER"]
LANGUAGE_CHOICES = ["en", "hi", "sa", "ur", "mr", "bn", "gu", "pa", "ta", "te", "kn", "ml"]

ACADEMIC_YEAR_RE = re.compile(r"^(\d{4})-(\d{2})$")
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")


class DocumentMetadataSerializer(serializers.Serializer):
    """Validates the metadata sent with an upload. The PDF itself is checked in the view."""

    title = serializers.CharField(
        max_length=255,
        error_messages={"required": "Enter a document title.", "blank": "Enter a document title."},
    )
    doc_type = serializers.ChoiceField(
        choices=Document.DocType.choices,
        error_messages={"required": "Choose a document type.",
                        "invalid_choice": "Choose a valid document type."},
    )
    audience = serializers.ChoiceField(
        choices=Document.Audience.choices,
        error_messages={"required": "Choose who can see this document.",
                        "invalid_choice": "Choose a valid visibility."},
    )
    class_level = serializers.IntegerField(
        min_value=1, max_value=12, required=False, allow_null=True,
        error_messages={"min_value": "Class must be between 1 and 12.",
                        "max_value": "Class must be between 1 and 12.",
                        "invalid": "Class must be a number between 1 and 12."},
    )
    subject = serializers.CharField(max_length=64, required=False, allow_blank=True, default="")
    chapter = serializers.CharField(max_length=255, required=False, allow_blank=True, default="")
    board = serializers.ChoiceField(choices=BOARD_CHOICES, required=False, allow_blank=True, default="")
    language = serializers.ChoiceField(choices=LANGUAGE_CHOICES, required=False, default="en")
    academic_year = serializers.CharField(max_length=9, required=False, allow_blank=True, default="")

    def validate_academic_year(self, value):
        value = value.strip()
        if not value:
            return value
        match = ACADEMIC_YEAR_RE.match(value)
        if not match:
            raise serializers.ValidationError("Use the format YYYY-YY, for example 2026-27.")
        start, end = int(match.group(1)), int(match.group(2))
        if (start + 1) % 100 != end:
            raise serializers.ValidationError(
                f"The second year must follow the first, e.g. {start}-{(start + 1) % 100:02d}."
            )
        return value

    def validate(self, data):
        # CharField trims whitespace by default; an all-space title becomes "".
        if data["doc_type"] in ACADEMIC_DOC_TYPES:
            errors = {}
            if data.get("class_level") is None:
                errors["class_level"] = "Class is required for this document type."
            if not data.get("subject"):
                errors["subject"] = "Subject is required for this document type."
            if errors:
                raise serializers.ValidationError(errors)
        return data


class DocumentUploadRequestSerializer(DocumentMetadataSerializer):
    """Upload request: the file's details (not the file itself) plus its metadata."""

    file_name = serializers.CharField(
        max_length=255,
        error_messages={"required": "Choose a PDF file.", "blank": "Choose a PDF file."},
    )
    file_size = serializers.IntegerField(
        min_value=1,
        error_messages={"required": "File size is missing.",
                        "min_value": "The file is empty.",
                        "invalid": "File size must be a number."},
    )
    content_type = serializers.CharField(
        max_length=100,
        error_messages={"required": "File type is missing.", "blank": "File type is missing."},
    )
    # Optional: sha256 of the file computed in the browser, used to catch duplicates early.
    sha256 = serializers.CharField(max_length=64, required=False, allow_blank=True, default="")

    def validate_file_name(self, value):
        if not value.lower().endswith(".pdf"):
            raise serializers.ValidationError("Only PDF files are allowed.")
        return value

    def validate_file_size(self, value):
        if value > settings.MAX_UPLOAD_MB * 1024 * 1024:
            raise serializers.ValidationError(f"The file is larger than {settings.MAX_UPLOAD_MB} MB.")
        return value

    def validate_content_type(self, value):
        if value.lower() != "application/pdf":
            raise serializers.ValidationError("Only PDF files are allowed.")
        return value.lower()

    def validate_sha256(self, value):
        value = value.strip().lower()
        if value and not SHA256_RE.match(value):
            raise serializers.ValidationError("Invalid file checksum.")
        return value
