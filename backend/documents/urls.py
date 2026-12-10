from django.urls import path

from . import views

urlpatterns = [
    path("", views.documents, name="documents"),
    path("index/rebuild/", views.rebuild_index, name="documents_index_rebuild"),
    path("index/status/", views.index_status, name="documents_index_status"),
    path("<str:filename>/", views.delete_document, name="documents_delete"),
]
