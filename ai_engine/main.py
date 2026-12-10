import os
import hmac
import threading
from datetime import datetime, timezone

from fastapi import BackgroundTasks, Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from dotenv import load_dotenv

from rag.vectorstore_manager import build_vectorstore, get_vectorstore
from agents.student_agent import create_student_agent

load_dotenv()

app = FastAPI(title="CampusAI Engine", version="0.2.0")
AI_ENGINE_API_KEY = os.getenv("AI_ENGINE_API_KEY", "")


def require_backend_key(x_internal_api_key: str | None = Header(default=None)):
    if not AI_ENGINE_API_KEY:
        raise HTTPException(status_code=503, detail="AI Engine service key is not configured.")
    if not x_internal_api_key or not hmac.compare_digest(x_internal_api_key, AI_ENGINE_API_KEY):
        raise HTTPException(status_code=401, detail="Not authorized to call the AI Engine.")

frontend_origins = os.getenv(
    "FRONTEND_ORIGINS",
    "http://localhost:3000,http://127.0.0.1:3000",
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[origin.strip() for origin in frontend_origins.split(",") if origin.strip()],
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)

# cache agents per school so we don't reload vectorstore on every request
_agent_cache: dict = {}


def get_agent(school_id: int, role: str):
    key = f"{school_id}:{role}"
    if key not in _agent_cache:
        if role == "student":
            vectorstore = get_vectorstore(school_id)
            if vectorstore is None:
                return None
            _agent_cache[key] = create_student_agent(vectorstore)
        else:
            return None
    return _agent_cache[key]


class ChatRequest(BaseModel):
    school_id: int
    user_id: int
    role: str
    message: str


class ChatResponse(BaseModel):
    reply: str
    agent_used: str


# index rebuild state per school (kept in memory; resets when the engine restarts)
_index_status: dict[int, dict] = {}
_index_lock = threading.Lock()


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _rebuild_index(school_id: int):
    try:
        vectorstore = build_vectorstore(school_id)
        # drop cached agents so the next chat loads the new index
        for key in [k for k in _agent_cache if k.startswith(f"{school_id}:")]:
            _agent_cache.pop(key, None)
        result = {
            "state": "done",
            "has_documents": vectorstore is not None,
            "chunks": vectorstore.index.ntotal if vectorstore is not None else 0,
        }
    except Exception as error:  # report any failure to the dashboard
        result = {"state": "failed", "error": str(error)}
    with _index_lock:
        _index_status[school_id] = {
            **_index_status.get(school_id, {}),
            **result,
            "finished_at": _now(),
        }


@app.post("/index/{school_id}/rebuild", status_code=202, dependencies=[Depends(require_backend_key)])
def rebuild_index(school_id: int, background_tasks: BackgroundTasks):
    with _index_lock:
        current = _index_status.get(school_id)
        if current and current.get("state") == "running":
            return current
        _index_status[school_id] = {"state": "running", "started_at": _now()}
    background_tasks.add_task(_rebuild_index, school_id)
    return _index_status[school_id]


@app.get("/index/{school_id}/status", dependencies=[Depends(require_backend_key)])
def index_status(school_id: int):
    with _index_lock:
        return _index_status.get(school_id, {"state": "idle"})


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/chat", response_model=ChatResponse, dependencies=[Depends(require_backend_key)])
def chat(request: ChatRequest):
    agent = get_agent(request.school_id, request.role)

    if agent is None:
        raise HTTPException(
            status_code=404,
            detail=f"No agent or documents found for school_id={request.school_id}, role={request.role}"
        )

    result = agent.invoke({
        "messages": [{"role": "user", "content": request.message}]
    })

    reply = result["messages"][-1].content

    if isinstance(reply, list):
        reply = " ".join(p.get("text", "") for p in reply if p.get("type") == "text")

    return ChatResponse(reply=reply, agent_used=f"{request.role}_agent")
