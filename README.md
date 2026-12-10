# CampusAI

CampusAI is a school-focused platform with a Django API, a FastAPI AI service, and a Next.js web app.

## Project layout

```text
backend/       Django API, authentication, schools and users
ai_engine/     FastAPI chat service and student RAG agent
frontend/      Next.js web application
docker-compose.yml
```

## Quick setup on a new laptop (Docker)

Docker is the simplest way to run all three services. Install [Git](https://git-scm.com/), [Docker Desktop](https://www.docker.com/products/docker-desktop/) (or Docker Engine with the Compose plugin), then clone the repository. Use the `dev` branch for the latest development code:

```bash
git clone --branch dev https://github.com/Rayyan934/campusAI.git
cd campusAI
```

Create local environment files from the examples:

```bash
cp backend/.env.example backend/.env
cp ai_engine/.env.example ai_engine/.env
cp frontend/.env.example frontend/.env.local
```

Install [Ollama](https://ollama.com/download), then download the default local model:

```bash
ollama pull qwen2.5:3b
```

Set `AI_ENGINE_API_KEY` in `backend/.env` and `ai_engine/.env` to the same random secret before starting the services. Do not use the example placeholder in a deployed environment. The frontend sends chat requests to Django with its JWT; Django verifies the student and forwards trusted user and school details to the AI Engine using this private key.

The AI Engine connects to Ollama at `http://localhost:11434` when run directly. With Docker Compose, it connects to Ollama running on your computer. The email settings in `backend/.env` are only needed to send OTP emails; configure a Resend API key and verified sender if you want that feature to deliver email.

Build and start the services:

```bash
docker compose up --build -d
```

Apply Django database migrations and create your own admin login:

```bash
docker compose exec backend uv run python manage.py migrate
docker compose exec backend uv run python manage.py createsuperuser
```

Open the services:

- Web app: <http://localhost:3000>
- Django API and admin: <http://localhost:8000> and <http://localhost:8000/admin/>
- AI Engine API docs: <http://localhost:8001/docs>
- AI Engine health check: <http://localhost:8001/health>

Stop the services with `docker compose down`. To start them again later, use `docker compose up -d` from the project directory. Your source files and local environment files stay on your laptop; Django's SQLite database is at `backend/db.sqlite3`.

## Local setup without Docker

Install Python 3.12 or later, [`uv`](https://docs.astral.sh/uv/getting-started/installation/), and Node.js 20 or later. From the project root, create the same three environment files using the `cp` commands above, then set the same `AI_ENGINE_API_KEY` value in `backend/.env` and `ai_engine/.env`. Open three terminal windows, each starting in the project root.

**Terminal 1 — Django backend**

```bash
cd backend
uv sync --frozen
uv run python manage.py migrate
uv run python manage.py createsuperuser  # one time; create your own login
uv run python manage.py runserver
```

**Terminal 2 — AI Engine**

```bash
cd ai_engine
uv sync --frozen
uv run uvicorn main:app --reload --port 8001
```

**Terminal 3 — frontend**

```bash
cd frontend
npm ci
npm run dev
```

The frontend expects Django at `http://localhost:8000`; that default is in `frontend/.env.local`. Django connects to the AI Engine at `http://localhost:8001` for local development. Restart the frontend after changing its environment file.

## Troubleshooting

- **The browser shows an empty or unavailable service:** confirm Docker is running and all three services started with `docker compose ps`; see service logs with `docker compose logs -f backend`, `docker compose logs -f ai_engine`, or `docker compose logs -f frontend`.
- **Admin or API reports missing database tables:** run `docker compose exec backend uv run python manage.py migrate` (Docker), or `cd backend && uv run python manage.py migrate` (local).
- **AI chat returns an error or no agent/documents:** confirm Ollama is running, the model in `ai_engine/.env` is downloaded with `ollama pull`, and the requested school's documents exist under `ai_engine/data/<school_id>/`.
- **A port is already in use:** stop the other process using port 3000, 8000, or 8001, or adjust the port mapping in `docker-compose.yml`.

## API overview

### Authentication and school management (Django)

| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/api/auth/login/` | Obtain JWT access and refresh tokens |
| `POST` | `/api/auth/refresh/` | Refresh an access token |
| `GET`, `POST` | `/api/schools/` | List or create schools (admin access) |
| `GET`, `PUT` | `/api/schools/{id}/` | View or update a school |
| `GET`, `POST` | `/api/users/` | List or add users (admin access) |

### Student chat

| Method | Endpoint | Description |
| --- | --- | --- |
| `POST` | `/api/ai/chat/` | Send a message with a JWT; Django derives the student and school from the authenticated user |

Example request body (send the JWT in the `Authorization: Bearer <access-token>` header):

```json
{
  "message": "Explain the summary of The Portrait of a Lady"
}
```

The AI Engine's internal `POST /chat` endpoint requires the shared service key and should only be called by Django. The current AI Engine has a student agent. It needs school documents in `ai_engine/data/<school_id>/`; other roles are not yet implemented in the AI Engine.

## User roles

| Role | Intended use |
| --- | --- |
| `student` | Textbook question answering |
| `teacher` | Lesson plans and worksheets |
| `principal` | Circulars and speeches |
| `office` | Certificates and notices |
| `parent` | Child guidance and communication |

## Development workflow

The `dev` branch is for active work; `main` is for release snapshots. Start work from an updated `dev` branch:

```bash
git switch dev
git pull origin dev
git switch -c feature/your-feature-name
```

Commit your changes and push the feature branch when ready:

```bash
git add .
git commit -m "Describe your change"
git push -u origin feature/your-feature-name
```

Merge completed features into `dev` through your team's usual review process. To bring a commit from another laptop, first push its branch from the original laptop, then run `git switch <branch>` and `git pull` on the other laptop.
