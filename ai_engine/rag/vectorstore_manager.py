import shutil
from pathlib import Path

from langchain_community.document_loaders import PyPDFLoader
from langchain_text_splitters import RecursiveCharacterTextSplitter
from langchain_huggingface import HuggingFaceEmbeddings
from langchain_community.vectorstores import FAISS

# Resolved from this file so the paths work whatever folder the app starts in.
ENGINE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ENGINE_DIR / "data"
VECTOR_DB_DIR = ENGINE_DIR / "vector_db"

_embedding_model = None


def get_embedding_model():
    global _embedding_model
    if _embedding_model is None:
        _embedding_model = HuggingFaceEmbeddings(
            model_name="sentence-transformers/all-mpnet-base-v2"
        )
    return _embedding_model


def build_vectorstore(school_id: int):
    """Build the index from data/<school_id>/*.pdf and save it.

    Replaces any existing index. Returns None (and removes the old index)
    when the school has no PDFs.
    """
    vector_path = VECTOR_DB_DIR / str(school_id)
    pdf_dir = DATA_DIR / str(school_id)
    pdf_paths = sorted(pdf_dir.glob("*.pdf")) if pdf_dir.exists() else []

    if not pdf_paths:
        shutil.rmtree(vector_path, ignore_errors=True)
        return None

    documents = []
    for pdf_path in pdf_paths:
        loader = PyPDFLoader(str(pdf_path))
        documents.extend(loader.load())

    splitter = RecursiveCharacterTextSplitter(chunk_size=1000, chunk_overlap=200)
    chunks = splitter.split_documents(documents)

    vectorstore = FAISS.from_documents(chunks, get_embedding_model())
    vector_path.mkdir(parents=True, exist_ok=True)
    vectorstore.save_local(str(vector_path))

    return vectorstore


def get_vectorstore(school_id: int):
    vector_path = VECTOR_DB_DIR / str(school_id)

    if vector_path.exists():
        return FAISS.load_local(
            str(vector_path),
            get_embedding_model(),
            allow_dangerous_deserialization=True
        )

    return build_vectorstore(school_id)
