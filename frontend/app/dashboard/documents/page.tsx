"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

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

interface UploadResult {
  name: string;
  ok: boolean;
  error?: string;
}

interface IndexStatus {
  state: "idle" | "running" | "done" | "failed";
  chunks?: number;
  has_documents?: boolean;
  error?: string;
  finished_at?: string;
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
  const fileInput = useRef<HTMLInputElement>(null);
  const [user, setUser] = useState<StoredUser | null>(null);
  const [schools, setSchools] = useState<School[]>([]);
  const [schoolId, setSchoolId] = useState<string>("");
  const [documents, setDocuments] = useState<DocumentFile[]>([]);
  const [selected, setSelected] = useState<File[]>([]);
  const [uploading, setUploading] = useState(false);
  const [results, setResults] = useState<UploadResult[]>([]);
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
    setResults([]); setMessage(""); setError("");
    loadDocuments();
    loadIndexStatus();
  }, [ready, loadDocuments, loadIndexStatus]);

  // poll while the index is being rebuilt
  useEffect(() => {
    if (indexStatus?.state !== "running") return;
    const timer = setInterval(loadIndexStatus, 3000);
    return () => clearInterval(timer);
  }, [indexStatus?.state, loadIndexStatus]);

  async function handleUpload(e: React.FormEvent) {
    e.preventDefault();
    if (selected.length === 0) return;
    setUploading(true); setResults([]); setMessage(""); setError("");

    const form = new FormData();
    selected.forEach((file) => form.append("files", file));
    if (isCompanyAdmin) form.append("school_id", schoolId);

    try {
      const res = await fetch(`${BACKEND}/api/documents/`, { method: "POST", headers: authHeader(), body: form });
      const data = await res.json();
      if (data.results) setResults(data.results);
      if (data.documents) setDocuments(data.documents);
      if (data.uploaded) setMessage(`${data.uploaded} file(s) uploaded. Click "Rebuild AI index" so the AI can use them.`);
      else if (!data.results) setError(data.error || data.detail || "Upload failed.");
      setSelected([]);
      if (fileInput.current) fileInput.current.value = "";
    } catch {
      setError("Could not connect to server.");
    } finally {
      setUploading(false);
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

        {ready && (
          <>
            {/* Upload */}
            <div style={card}>
              <h3 style={{ fontWeight: 600, marginBottom: 6 }}>Upload PDFs</h3>
              <p style={{ fontSize: 13, color: "#71717a", marginBottom: 16 }}>
                Textbooks, notes, question papers. PDF only, up to 50 MB each.
              </p>
              <form onSubmit={handleUpload} style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
                <input ref={fileInput} type="file" accept="application/pdf,.pdf" multiple
                  onChange={(e) => setSelected(Array.from(e.target.files || []))} />
                <button type="submit" disabled={uploading || selected.length === 0}
                  style={{ ...primaryButton, opacity: uploading || selected.length === 0 ? 0.5 : 1 }}>
                  {uploading ? "Uploading..." : `Upload${selected.length ? ` (${selected.length})` : ""}`}
                </button>
              </form>
              {results.length > 0 && (
                <ul style={{ marginTop: 14, fontSize: 13, listStyle: "none", padding: 0 }}>
                  {results.map((r) => (
                    <li key={r.name} style={{ color: r.ok ? "#16a34a" : "#ef4444", marginBottom: 4 }}>
                      {r.ok ? "✓" : "✗"} {r.name}{r.error ? ` — ${r.error}` : ""}
                    </li>
                  ))}
                </ul>
              )}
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
