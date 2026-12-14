FROM python:3.12-slim

WORKDIR /app

COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv

# Keep the virtual environment outside /app so the source bind mount
# in docker-compose.yml does not hide it (or use the host's macOS .venv).
ENV UV_PROJECT_ENVIRONMENT=/opt/venv \
    PYTHONUNBUFFERED=1

COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-install-project

COPY . .

EXPOSE 8000

# Apply migrations on start (the database file lives in the mounted folder).
CMD ["sh", "-c", "uv run --frozen python manage.py migrate --no-input && uv run --frozen python manage.py runserver 0.0.0.0:8000"]
