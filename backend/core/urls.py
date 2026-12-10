from django.contrib import admin
from django.urls import path, include
from rest_framework_simplejwt.views import TokenObtainPairView, TokenRefreshView
from ai_proxy.views import chat

urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/auth/login/", TokenObtainPairView.as_view(), name="token_obtain"),
    path("api/auth/refresh/", TokenRefreshView.as_view(), name="token_refresh"),
    path("api/schools/", include("schools.urls")),
    path("api/users/", include("users.urls")),
    path("api/auth/", include("authentication.urls")),
    path("api/ai/chat/", chat, name="ai_chat"),
    path("api/documents/", include("documents.urls")),
]
