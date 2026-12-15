from django.db import models
import uuid
class Document(models.Model):
    class DocType(models.TextChoices):
        TEXTBOOK = "textbook"
        NOTES = "notes"
        QUESTION_PAPER = "question_paper"
        ANSWER_KEY = "answer_key"
        SYLLABUS = "syllabus"
        CIRCULAR = "circular"
        TIMETABLE = "timetable"
        POLICY = "policy"

    class Audience(models.TextChoices):
        ALL = "all"
        STUDENTS = "students"
        TEACHERS = "teachers"
        STAFF = "staff"

    class Status(models.TextChoices):
        PENDING_UPLOAD = "pending_upload"   # URL issued, file not confirmed yet
        UPLOADED = "uploaded"               # file in storage, job queued
        PROCESSING = "processing"
        READY = "ready"                     # searchable
        FAILED = "failed"

    id             = models.UUIDField(primary_key=True, default=uuid.uuid4)
    school         = models.ForeignKey("schools.School", null=True, blank=True,
                                       on_delete=models.CASCADE)  # null = global library
    title          = models.CharField(max_length=255)
    doc_type       = models.CharField(max_length=32, choices=DocType.choices)
    audience       = models.CharField(max_length=16, choices=Audience.choices)
    class_level    = models.PositiveSmallIntegerField(null=True, blank=True)
    subject        = models.CharField(max_length=64, blank=True)
    chapter        = models.CharField(max_length=255, blank=True)
    board          = models.CharField(max_length=16, blank=True)
    language       = models.CharField(max_length=8, default="en")
    academic_year  = models.CharField(max_length=9, blank=True)

    storage_key    = models.CharField(max_length=512, unique=True)
    original_name  = models.CharField(max_length=255)
    file_size      = models.PositiveBigIntegerField(null=True)
    sha256         = models.CharField(max_length=64, db_index=True, blank=True)
    page_count     = models.PositiveIntegerField(null=True)
    version        = models.PositiveIntegerField(default=1)

    status         = models.CharField(max_length=16, choices=Status.choices,
                                      default=Status.PENDING_UPLOAD)
    error          = models.TextField(blank=True)
    chunk_count    = models.PositiveIntegerField(default=0)
    embedding_model = models.CharField(max_length=128, blank=True)
    processed_at   = models.DateTimeField(null=True)

    uploaded_by    = models.ForeignKey("users.User", null=True, on_delete=models.SET_NULL)
    created_at     = models.DateTimeField(auto_now_add=True)
    updated_at     = models.DateTimeField(auto_now=True)
    deleted_at     = models.DateTimeField(null=True)  # soft delete

    class Meta:
        indexes = [
            models.Index(fields=["school", "status"]),
            models.Index(fields=["school", "class_level", "subject"]),
        ]
        constraints = [
            models.UniqueConstraint(
                fields=["school", "sha256"],
                condition=models.Q(deleted_at__isnull=True) & ~models.Q(sha256=""),
                name="unique_active_file_per_school",
            ),
        ]

