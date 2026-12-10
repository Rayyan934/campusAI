import os
import hmac

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from dotenv import load_dotenv

from rag.vectorstore_manager import get_vectorstore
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
