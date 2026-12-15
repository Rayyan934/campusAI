"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import UploadDocumentForm, { type UploadFormValues } from "./UploadDocumentForm";

const BACKEND = process.env.NEXT_PUBLIC_BACKEND_URL || "http://localhost:8000";
const ALLOWED_ROLES = ["principal", "office", "company_admin"];
const HOME_ROUTES: Record<string, string> = {
  company_admin: "/dashboard/admin",
  principal: "/dashboard/principal",
  office: "/dashboard/office",
};

interface StoredUser {
  name: string;
  role: string;
  school_id: number | null;
  school_name: string | null;
}

interface School {
  id: number;
  name: string;
}

interface DocumentFile {
  name: string;
  size: number;
  modified_at: string;
}

interface IndexStatus {
  state: "idle" | "running" | "done" | "failed";
  chunks?: number;
  has_documents?: boolean;
  error?: string;
  finished_at?: string;
}

interface UploadTicket {
  document_id: string;
  status: string;
  upload_url: string;
  upload_method: string;
  upload_headers: Record<string, string>;
  expires_in: number;
}

// sha256 of the file in the browser, so Django can reject duplicates before the upload.
// crypto.subtle only exists on secure pages (https or localhost); skip it otherwise.
async function sha256Hex(file: File): Promise<string> {
  if (!globalThis.crypto?.subtle) return "";
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

// PUT the file to the presigned MinIO URL. XMLHttpRequest (not fetch) so we get progress.
// No Authorization header: the signed URL itself grants permission.
function putToStorage(
  ticket: UploadTicket,
  file: File,
  onProgress: (percent: number) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(ticket.upload_method || "PUT", ticket.upload_url);
    Object.entries(ticket.upload_headers || {}).forEach(([k, v]) => xhr.setRequestHeader(k, v));
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(new Error(`Storage returned HTTP ${xhr.status}.`));
    xhr.onerror = () => reject(new Error("Could not reach file storage (MinIO)."));
    xhr.send(file);
  });
}

function formatSize(bytes: number) {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const card: React.CSSProperties = {
  background: "#fff",
  padding: 24,
  borderRadius: 12,
  boxShadow: "0 1px 4px rgba(0,0,0,0.06)",
  marginBottom: 20,
};
const primaryButton: React.CSSProperties = {
  background: "#4f46e5",
  color: "#fff",
  border: "none",
  padding: "9px 18px",
  borderRadius: 8,
  fontWeight: 600,
  cursor: "pointer",
};

export default function DocumentsDashboard() {
  const router = useRouter();
  const [user, setUser] = useState<StoredUser | null>(null);
  const [schools, setSchools] = useState<School[]>([]);
  const [schoolId, setSchoolId] = useState<string>("");
  const [documents, setDocuments] = useState<DocumentFile[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [indexStatus, setIndexStatus] = useState<IndexStatus | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const isCompanyAdmin = user?.role === "company_admin";

  function authHeader() {
    return { Authorization: `Bearer ${localStorage.getItem("access")}` };
  }

  // company admins pick a school; school admins always use their own
  const schoolQuery = useCallback(
    () => (isCompanyAdmin && schoolId ? `?school_id=${schoolId}` : ""),
    [isCompanyAdmin, schoolId],
  );

  useEffect(() => {
    const stored = localStorage.getItem("user");
    if (!stored || !localStorage.getItem("access")) { router.push("/"); return; }
    const parsed: StoredUser = JSON.parse(stored);
    if (!ALLOWED_ROLES.includes(parsed.role)) { router.push("/"); return; }
    setUser(parsed);
    if (parsed.role === "company_admin") {
      fetch(`${BACKEND}/api/schools/`, { headers: authHeader() })
        .then((r) => (r.ok ? r.json() : []))
        .then(setSchools);
    }
  }, [router]);

  const ready = !!user && (!isCompanyAdmin || !!schoolId);

  const loadDocuments = useCallback(async () => {
    const res = await fetch(`${BACKEND}/api/documents/${schoolQuery()}`, { headers: authHeader() });
    const data = await res.json();
    if (res.ok) setDocuments(data.documents);
    else setError(data.error || data.detail || "Could not load documents.");
  }, [schoolQuery]);

  const loadIndexStatus = useCallback(async () => {
    const res = await fetch(`${BACKEND}/api/documents/index/status/${schoolQuery()}`, { headers: authHeader() });
    const data = await res.json();
    if (res.ok) setIndexStatus(data);
    else setIndexStatus({ state: "failed", error: data.error || data.detail || "AI Engine unavailable." });
  }, [schoolQuery]);

  useEffect(() => {
    if (!ready) return;
    setMessage(""); setError("");
    loadDocuments();
    loadIndexStatus();
  }, [ready, loadDocuments, loadIndexStatus]);

  // poll while the index is being rebuilt
  useEffect(() => {
    if (indexStatus?.state !== "running") return;
    const timer = setInterval(loadIndexStatus, 3000);
    return () => clearInterval(timer);
  }, [indexStatus?.state, loadIndexStatus]);

  // Called by <UploadDocumentForm> with validated values. Two steps:
  //   1. POST /api/documents/  (file details + metadata, JSON) -> Django saves a
  //      Document (status "pending_upload") and returns a presigned upload URL.
  //   2. PUT the PDF straight to MinIO with that URL.
  // Returns true to clear the form, false to keep what the admin entered.
  async function handleSubmit(values: UploadFormValues): Promise<boolean> {
    setSubmitting(true); setMessage(""); setError(""); setUploadProgress(null);

    try {
      // Step 1: ask Django for an upload URL.
      const sha256 = await sha256Hex(values.file);
      const res = await fetch(`${BACKEND}/api/documents/`, {
        method: "POST",
        headers: { ...authHeader(), "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(isCompanyAdmin ? { school_id: Number(schoolId) } : {}),
          file_name: values.file.name,
          file_size: values.file.size,
          content_type: values.file.type || "application/pdf",
          sha256,
          title: values.title,
          doc_type: values.doc_type,
          audience: values.audience,
          class_level: values.class_level,
          subject: values.subject,
          chapter: values.chapter,
          board: values.board,
          language: values.language,
          academic_year: values.academic_year,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || data.detail || `Upload failed (HTTP ${res.status}).`);
        return false;
      }

      // Step 2: send the PDF directly to MinIO.
      setUploadProgress(0);
      try {
        await putToStorage(data as UploadTicket, values.file, setUploadProgress);
      } catch (e) {
        setError(
          `The document was registered but the file could not be uploaded: ${
            e instanceof Error ? e.message : "unknown error"
          } Please try again.`,
        );
        return false;
      }

      setMessage(`"${values.title}" uploaded successfully.`);
      return true;
    } catch {
      setError("Could not connect to the server. Check that the backend is running.");
      return false;
    } finally {
      setSubmitting(false);
      setUploadProgress(null);
    }
  }

  async function handleDelete(name: string) {
    if (!confirm(`Delete ${name}?`)) return;
    setMessage(""); setError("");
    const res = await fetch(
      `${BACKEND}/api/documents/${encodeURIComponent(name)}/${schoolQuery()}`,
      { method: "DELETE", headers: authHeader() },
    );
    const data = await res.json();
    if (res.ok) {
      setDocuments(data.documents);
      setMessage(`${name} deleted. Rebuild the AI index to remove it from answers.`);
    } else {
      setError(data.error || data.detail || "Delete failed.");
    }
  }

  async function handleRebuild() {
    setMessage(""); setError("");
    const res = await fetch(`${BACKEND}/api/documents/index/rebuild/${schoolQuery()}`, {
      method: "POST",
      headers: authHeader(),
    });
    const data = await res.json();
    if (res.ok) setIndexStatus(data);
    else setError(data.error || data.detail || "Could not start the rebuild.");
  }

  function logout() {
    localStorage.clear();
    router.push("/");
  }

  if (!user) return null;

  return (
    <div style={{ minHeight: "100vh", background: "#f4f4f5" }}>
      <div style={{ background: "#4f46e5", color: "#fff", padding: "16px 32px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h2 style={{ fontSize: 18, fontWeight: 700 }}>
          CampusAI — School Documents{user.school_name ? ` · ${user.school_name}` : ""}
        </h2>
        <div style={{ display: "flex", gap: 8 }}>
          <button onClick={() => router.push(HOME_ROUTES[user.role])}
            style={{ background: "rgba(255,255,255,0.2)", border: "none", color: "#fff", padding: "6px 14px", borderRadius: 6, cursor: "pointer" }}>
            ← Back
          </button>
          <button onClick={logout}
            style={{ background: "rgba(255,255,255,0.2)", border: "none", color: "#fff", padding: "6px 14px", borderRadius: 6, cursor: "pointer" }}>
            Logout
          </button>
        </div>
      </div>

      <div style={{ padding: "24px 32px", maxWidth: 860 }}>
        {isCompanyAdmin && (
          <div style={card}>
            <label style={{ fontSize: 13, fontWeight: 600, display: "block", marginBottom: 6 }}>School</label>
            <select value={schoolId} onChange={(e) => setSchoolId(e.target.value)}
              style={{ width: "100%", padding: "9px 12px", border: "1px solid #e4e4e7", borderRadius: 8, fontSize: 14 }}>
              <option value="">Select a school</option>
              {schools.map((s) => <option key={s.id} value={s.id}>{s.name} (id {s.id})</option>)}
            </select>
          </div>
        )}

        {message && <p style={{ color: "#16a34a", marginBottom: 16, fontWeight: 500 }}>{message}</p>}
        {error && <p style={{ color: "#ef4444", marginBottom: 16 }}>{error}</p>}
        {uploadProgress !== null && (
          <div style={{ marginBottom: 16 }}>
            <p style={{ fontSize: 13, color: "#4f46e5", marginBottom: 6 }}>Uploading to storage… {uploadProgress}%</p>
            <div style={{ height: 6, background: "#e4e4e7", borderRadius: 3 }}>
              <div style={{ width: `${uploadProgress}%`, height: 6, background: "#4f46e5", borderRadius: 3, transition: "width 0.2s" }} />
            </div>
          </div>
        )}

        {ready && (
          <>
            {/* Upload */}
            <div style={card}>
              <h3 style={{ fontWeight: 600, marginBottom: 6 }}>Upload a document</h3>
              <p style={{ fontSize: 13, color: "#71717a", marginBottom: 20 }}>
                Fields marked <span style={{ color: "#ef4444" }}>*</span> are required.
              </p>
              <UploadDocumentForm onSubmit={handleSubmit} submitting={submitting} />
            </div>

            {/* AI index */}
            <div style={{ ...card, display: "flex", alignItems: "center", gap: 16 }}>
              <div style={{ flex: 1 }}>
                <h3 style={{ fontWeight: 600, marginBottom: 4 }}>AI index</h3>
                <p style={{ fontSize: 13, color: "#71717a" }}>
                  {!indexStatus || indexStatus.state === "idle"
                    ? "Rebuild after uploading or deleting files so the AI uses the latest documents."
                    : indexStatus.state === "running"
                      ? "Rebuilding… this can take a few minutes for large books."
                      : indexStatus.state === "done"
                        ? indexStatus.has_documents
                          ? `Up to date: ${indexStatus.chunks} chunks indexed.`
                          : "No PDFs to index."
                        : `Failed: ${indexStatus.error}`}
                </p>
              </div>
              <button onClick={handleRebuild} disabled={indexStatus?.state === "running"}
                style={{ ...primaryButton, opacity: indexStatus?.state === "running" ? 0.5 : 1 }}>
                {indexStatus?.state === "running" ? "Rebuilding..." : "Rebuild AI index"}
              </button>
            </div>

            {/* List */}
            <div style={card}>
              <h3 style={{ fontWeight: 600, marginBottom: 14 }}>Documents ({documents.length})</h3>
              {documents.length === 0 && <p style={{ color: "#71717a", fontSize: 14 }}>No documents uploaded yet.</p>}
              {documents.map((d) => (
                <div key={d.name} style={{ display: "flex", alignItems: "center", gap: 12, padding: "10px 0", borderTop: "1px solid #f4f4f5" }}>
                  <span style={{ fontSize: 18 }}>📄</span>
                  <div style={{ flex: 1 }}>
                    <p style={{ fontWeight: 500, fontSize: 14 }}>{d.name}</p>
                    <p style={{ fontSize: 12, color: "#71717a" }}>
                      {formatSize(d.size)} · {new Date(d.modified_at).toLocaleString()}
                    </p>
                  </div>
                  <button onClick={() => handleDelete(d.name)}
                    style={{ background: "#fee2e2", color: "#ef4444", border: "none", padding: "6px 12px", borderRadius: 6, cursor: "pointer", fontSize: 13 }}>
                    Delete
                  </button>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
