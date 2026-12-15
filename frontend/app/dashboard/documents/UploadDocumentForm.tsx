"use client";

import { useRef, useState } from "react";

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

export const MAX_UPLOAD_MB = 50;

export type DocType =
  | "textbook"
  | "notes"
  | "question_paper"
  | "answer_key"
  | "syllabus"
  | "circular"
  | "timetable"
  | "policy";

export type Audience = "all" | "students" | "teachers" | "staff";

const DOC_TYPES: { value: DocType; label: string }[] = [
  { value: "textbook", label: "Textbook" },
  { value: "notes", label: "Notes" },
  { value: "question_paper", label: "Question paper" },
  { value: "answer_key", label: "Answer key" },
  { value: "syllabus", label: "Syllabus" },
  { value: "circular", label: "Circular" },
  { value: "timetable", label: "Timetable" },
  { value: "policy", label: "Policy" },
];

const AUDIENCES: { value: Audience; label: string; help: string }[] = [
  { value: "all", label: "All", help: "Students, parents, teachers and staff" },
  { value: "students", label: "Students", help: "Students, teachers and staff" },
  { value: "teachers", label: "Teachers", help: "Teachers, principal and staff only" },
  { value: "staff", label: "Staff", help: "Principal and office staff only" },
];

// Suggested visibility for each type (the admin can change it).
const DEFAULT_AUDIENCE: Record<DocType, Audience> = {
  textbook: "all",
  notes: "students",
  question_paper: "students",
  answer_key: "teachers",
  syllabus: "all",
  circular: "all",
  timetable: "all",
  policy: "staff",
};

// Class and Subject are required for these types.
const ACADEMIC_TYPES: DocType[] = ["textbook", "notes", "question_paper", "answer_key"];
// Academic fields are optional and hidden unless the admin opens them.
const NON_ACADEMIC_TYPES: DocType[] = ["circular", "timetable", "policy"];

const CLASS_LEVELS = Array.from({ length: 12 }, (_, i) => i + 1);

const SUBJECT_SUGGESTIONS = [
  "English", "Hindi", "Sanskrit", "Mathematics", "Science", "Physics", "Chemistry",
  "Biology", "Social Science", "History", "Geography", "Political Science",
  "Economics", "Accountancy", "Business Studies", "Computer Science",
];

const BOARDS = [
  { value: "CBSE", label: "CBSE" },
  { value: "ICSE", label: "ICSE" },
  { value: "STATE", label: "State Board" },
  { value: "IB", label: "IB" },
  { value: "OTHER", label: "Other" },
];

const LANGUAGES = [
  { value: "en", label: "English" },
  { value: "hi", label: "Hindi" },
  { value: "sa", label: "Sanskrit" },
  { value: "ur", label: "Urdu" },
  { value: "mr", label: "Marathi" },
  { value: "bn", label: "Bengali" },
  { value: "gu", label: "Gujarati" },
  { value: "pa", label: "Punjabi" },
  { value: "ta", label: "Tamil" },
  { value: "te", label: "Telugu" },
  { value: "kn", label: "Kannada" },
  { value: "ml", label: "Malayalam" },
];

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Clean, validated values handed to the parent's onSubmit. */
export interface UploadFormValues {
  file: File;
  title: string;
  doc_type: DocType;
  audience: Audience;
  class_level: number | null;
  subject: string;
  chapter: string;
  board: string;
  language: string;
  academic_year: string;
}

interface FormState {
  file: File | null;
  title: string;
  doc_type: DocType | "";
  audience: Audience | "";
  class_level: string;
  subject: string;
  chapter: string;
  board: string;
  language: string;
  academic_year: string;
}

type Field = keyof FormState;
type Errors = Partial<Record<Field, string>>;

const EMPTY_FORM: FormState = {
  file: null,
  title: "",
  doc_type: "",
  audience: "",
  class_level: "",
  subject: "",
  chapter: "",
  board: "",
  language: "en",
  academic_year: "",
};

interface Props {
  /** Called with validated values. Return true to clear the form afterwards. */
  onSubmit: (values: UploadFormValues) => Promise<boolean> | boolean;
  submitting?: boolean;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function titleFromFileName(name: string) {
  return name.replace(/\.pdf$/i, "").replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
}

function isPdf(file: File) {
  return file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
}

function validate(form: FormState, academicShown: boolean): Errors {
  const errors: Errors = {};
  const academicRequired = form.doc_type !== "" && ACADEMIC_TYPES.includes(form.doc_type);

  if (!form.file) errors.file = "Choose a PDF file.";
  else if (!isPdf(form.file)) errors.file = "Only PDF files are allowed.";
  else if (form.file.size === 0) errors.file = "The file is empty.";
  else if (form.file.size > MAX_UPLOAD_MB * 1024 * 1024)
    errors.file = `The file is larger than ${MAX_UPLOAD_MB} MB.`;

  if (!form.title.trim()) errors.title = "Enter a document title.";
  else if (form.title.trim().length > 255) errors.title = "Title must be 255 characters or fewer.";

  if (!form.doc_type) errors.doc_type = "Choose a document type.";
  if (!form.audience) errors.audience = "Choose who can see this document.";

  if (academicShown) {
    if (academicRequired && !form.class_level) errors.class_level = "Class is required for this document type.";
    if (academicRequired && !form.subject.trim()) errors.subject = "Subject is required for this document type.";
    if (form.subject.trim().length > 64) errors.subject = "Subject must be 64 characters or fewer.";
    if (form.chapter.trim().length > 255) errors.chapter = "Chapter must be 255 characters or fewer.";
  }

  const year = form.academic_year.trim();
  if (year) {
    const match = /^(\d{4})-(\d{2})$/.exec(year);
    if (!match) {
      errors.academic_year = "Use the format YYYY-YY, for example 2026-27.";
    } else {
      const start = Number(match[1]);
      const end = Number(match[2]);
      if ((start + 1) % 100 !== end) {
        const expected = String((start + 1) % 100).padStart(2, "0");
        errors.academic_year = `The second year must follow the first, e.g. ${start}-${expected}.`;
      }
    }
  }

  return errors;
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const labelStyle: React.CSSProperties = { fontSize: 13, fontWeight: 600, display: "block", marginBottom: 6 };
const inputStyle = (invalid: boolean): React.CSSProperties => ({
  width: "100%",
  padding: "9px 12px",
  border: `1px solid ${invalid ? "#ef4444" : "#e4e4e7"}`,
  borderRadius: 8,
  fontSize: 14,
  background: "#fff",
});
const errorStyle: React.CSSProperties = { color: "#ef4444", fontSize: 12, marginTop: 4 };
const helpStyle: React.CSSProperties = { color: "#71717a", fontSize: 12, marginTop: 4 };
const sectionTitle: React.CSSProperties = {
  fontSize: 12, fontWeight: 700, textTransform: "uppercase", letterSpacing: 0.5,
  color: "#71717a", margin: "22px 0 12px",
};
const grid: React.CSSProperties = { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 };
const required = <span style={{ color: "#ef4444" }}> *</span>;

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function UploadDocumentForm({ onSubmit, submitting = false }: Props) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [touched, setTouched] = useState<Partial<Record<Field, boolean>>>({});
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [titleEdited, setTitleEdited] = useState(false);
  const [audienceEdited, setAudienceEdited] = useState(false);
  const [academicOpen, setAcademicOpen] = useState(false);

  const docType = form.doc_type;
  const isAcademic = docType !== "" && ACADEMIC_TYPES.includes(docType);
  const isNonAcademic = docType !== "" && NON_ACADEMIC_TYPES.includes(docType);
  // Academic types and syllabus always show the section; others on request.
  const showAcademic = docType !== "" && (!isNonAcademic || academicOpen);

  const errors = validate(form, showAcademic);
  const visibleError = (field: Field) =>
    touched[field] || submitAttempted ? errors[field] : undefined;

  function set<K extends Field>(field: K, value: FormState[K]) {
    setForm((prev) => ({ ...prev, [field]: value }));
  }

  function touch(field: Field) {
    setTouched((prev) => ({ ...prev, [field]: true }));
  }

  function handleFile(file: File | null) {
    setForm((prev) => ({
      ...prev,
      file,
      // Pre-fill the title from the file name until the admin edits it.
      title: !titleEdited && file ? titleFromFileName(file.name) : prev.title,
    }));
    touch("file");
  }

  function handleDocType(value: DocType | "") {
    setForm((prev) => ({
      ...prev,
      doc_type: value,
      // Suggest a visibility until the admin picks one.
      audience: !audienceEdited && value ? DEFAULT_AUDIENCE[value] : prev.audience,
    }));
    if (value && !NON_ACADEMIC_TYPES.includes(value)) setAcademicOpen(false);
    touch("doc_type");
  }

  function reset() {
    setForm(EMPTY_FORM);
    setTouched({});
    setSubmitAttempted(false);
    setTitleEdited(false);
    setAudienceEdited(false);
    setAcademicOpen(false);
    if (fileInput.current) fileInput.current.value = "";
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitAttempted(true);
    if (Object.keys(errors).length > 0) return;

    const includeAcademic = showAcademic;
    const values: UploadFormValues = {
      file: form.file as File,
      title: form.title.trim(),
      doc_type: form.doc_type as DocType,
      audience: form.audience as Audience,
      class_level: includeAcademic && form.class_level ? Number(form.class_level) : null,
      subject: includeAcademic ? form.subject.trim() : "",
      chapter: includeAcademic ? form.chapter.trim() : "",
      board: includeAcademic ? form.board : "",
      language: form.language || "en",
      academic_year: form.academic_year.trim(),
    };

    const ok = await onSubmit(values);
    if (ok) reset();
  }

  const errorCount = submitAttempted ? Object.keys(errors).length : 0;

  return (
    <form onSubmit={handleSubmit} noValidate>
      {errorCount > 0 && (
        <div role="alert" style={{ background: "#fef2f2", color: "#b91c1c", padding: "10px 14px", borderRadius: 8, fontSize: 13, marginBottom: 16 }}>
          Please fix {errorCount === 1 ? "the highlighted field" : `the ${errorCount} highlighted fields`} before uploading.
        </div>
      )}

      {/* ---------------- Required fields ---------------- */}
      <p style={{ ...sectionTitle, marginTop: 0 }}>Required fields</p>

      <div style={{ marginBottom: 16 }}>
        <label htmlFor="doc-file" style={labelStyle}>PDF file{required}</label>
        <input
          id="doc-file"
          ref={fileInput}
          type="file"
          accept="application/pdf,.pdf"
          onChange={(e) => handleFile(e.target.files?.[0] ?? null)}
          aria-invalid={!!visibleError("file")}
          aria-describedby="doc-file-msg"
        />
        <p id="doc-file-msg" style={visibleError("file") ? errorStyle : helpStyle}>
          {visibleError("file") ??
            (form.file
              ? `${form.file.name} · ${(form.file.size / (1024 * 1024)).toFixed(1)} MB`
              : `PDF only, up to ${MAX_UPLOAD_MB} MB.`)}
        </p>
      </div>

      <div style={{ marginBottom: 16 }}>
        <label htmlFor="doc-title" style={labelStyle}>Document title{required}</label>
        <input
          id="doc-title"
          type="text"
          value={form.title}
          maxLength={255}
          placeholder="e.g. Hornbill – Chapter 1: The Portrait of a Lady"
          onChange={(e) => { set("title", e.target.value); setTitleEdited(true); }}
          onBlur={() => touch("title")}
          style={inputStyle(!!visibleError("title"))}
          aria-invalid={!!visibleError("title")}
          aria-describedby="doc-title-msg"
        />
        {visibleError("title") && <p id="doc-title-msg" style={errorStyle}>{visibleError("title")}</p>}
      </div>

      <div style={grid}>
        <div>
          <label htmlFor="doc-type" style={labelStyle}>Document type{required}</label>
          <select
            id="doc-type"
            value={form.doc_type}
            onChange={(e) => handleDocType(e.target.value as DocType | "")}
            onBlur={() => touch("doc_type")}
            style={inputStyle(!!visibleError("doc_type"))}
            aria-invalid={!!visibleError("doc_type")}
            aria-describedby="doc-type-msg"
          >
            <option value="">Select a type</option>
            {DOC_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
          {visibleError("doc_type") && <p id="doc-type-msg" style={errorStyle}>{visibleError("doc_type")}</p>}
        </div>

        <div>
          <label htmlFor="doc-audience" style={labelStyle}>Visibility{required}</label>
          <select
            id="doc-audience"
            value={form.audience}
            onChange={(e) => { set("audience", e.target.value as Audience | ""); setAudienceEdited(true); }}
            onBlur={() => touch("audience")}
            style={inputStyle(!!visibleError("audience"))}
            aria-invalid={!!visibleError("audience")}
            aria-describedby="doc-audience-msg"
          >
            <option value="">Select who can see it</option>
            {AUDIENCES.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
          </select>
          <p id="doc-audience-msg" style={visibleError("audience") ? errorStyle : helpStyle}>
            {visibleError("audience") ??
              (form.audience ? AUDIENCES.find((a) => a.value === form.audience)?.help : "Suggested from the document type.")}
          </p>
        </div>
      </div>

      {/* ---------------- Academic information ---------------- */}
      {docType === "" && (
        <p style={{ ...helpStyle, marginTop: 20 }}>Choose a document type to see the academic fields.</p>
      )}

      {isNonAcademic && !academicOpen && (
        <button
          type="button"
          onClick={() => setAcademicOpen(true)}
          style={{ marginTop: 20, background: "none", border: "none", color: "#4f46e5", fontWeight: 600, fontSize: 13, cursor: "pointer", padding: 0 }}
        >
          + Add academic details (optional)
        </button>
      )}

      {showAcademic && (
        <>
          <p style={sectionTitle}>
            Academic information
            {!isAcademic && <span style={{ textTransform: "none", fontWeight: 500 }}> · optional</span>}
            {isNonAcademic && (
              <button
                type="button"
                onClick={() => setAcademicOpen(false)}
                style={{ marginLeft: 10, background: "none", border: "none", color: "#4f46e5", fontSize: 12, cursor: "pointer", textTransform: "none" }}
              >
                Remove
              </button>
            )}
          </p>

          <div style={grid}>
            <div>
              <label htmlFor="doc-class" style={labelStyle}>Class{isAcademic && required}</label>
              <select
                id="doc-class"
                value={form.class_level}
                onChange={(e) => set("class_level", e.target.value)}
                onBlur={() => touch("class_level")}
                style={inputStyle(!!visibleError("class_level"))}
                aria-invalid={!!visibleError("class_level")}
                aria-describedby="doc-class-msg"
              >
                <option value="">Select class</option>
                {CLASS_LEVELS.map((c) => <option key={c} value={c}>Class {c}</option>)}
              </select>
              {visibleError("class_level") && <p id="doc-class-msg" style={errorStyle}>{visibleError("class_level")}</p>}
            </div>

            <div>
              <label htmlFor="doc-subject" style={labelStyle}>Subject{isAcademic && required}</label>
              <input
                id="doc-subject"
                type="text"
                list="subject-suggestions"
                value={form.subject}
                maxLength={64}
                placeholder="e.g. English"
                onChange={(e) => set("subject", e.target.value)}
                onBlur={() => touch("subject")}
                style={inputStyle(!!visibleError("subject"))}
                aria-invalid={!!visibleError("subject")}
                aria-describedby="doc-subject-msg"
              />
              <datalist id="subject-suggestions">
                {SUBJECT_SUGGESTIONS.map((s) => <option key={s} value={s} />)}
              </datalist>
              {visibleError("subject") && <p id="doc-subject-msg" style={errorStyle}>{visibleError("subject")}</p>}
            </div>

            <div>
              <label htmlFor="doc-chapter" style={labelStyle}>Chapter <span style={{ fontWeight: 400, color: "#71717a" }}>(optional)</span></label>
              <input
                id="doc-chapter"
                type="text"
                value={form.chapter}
                maxLength={255}
                placeholder="e.g. 1 – The Portrait of a Lady"
                onChange={(e) => set("chapter", e.target.value)}
                onBlur={() => touch("chapter")}
                style={inputStyle(!!visibleError("chapter"))}
                aria-invalid={!!visibleError("chapter")}
              />
              {visibleError("chapter") && <p style={errorStyle}>{visibleError("chapter")}</p>}
            </div>

            <div>
              <label htmlFor="doc-board" style={labelStyle}>Board <span style={{ fontWeight: 400, color: "#71717a" }}>(optional)</span></label>
              <select
                id="doc-board"
                value={form.board}
                onChange={(e) => set("board", e.target.value)}
                style={inputStyle(false)}
              >
                <option value="">Select board</option>
                {BOARDS.map((b) => <option key={b.value} value={b.value}>{b.label}</option>)}
              </select>
            </div>
          </div>
        </>
      )}

      {/* ---------------- Additional information ---------------- */}
      <p style={sectionTitle}>Additional information</p>
      <div style={grid}>
        <div>
          <label htmlFor="doc-language" style={labelStyle}>Language</label>
          <select
            id="doc-language"
            value={form.language}
            onChange={(e) => set("language", e.target.value)}
            style={inputStyle(false)}
          >
            {LANGUAGES.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
          </select>
        </div>

        <div>
          <label htmlFor="doc-year" style={labelStyle}>Academic year <span style={{ fontWeight: 400, color: "#71717a" }}>(optional)</span></label>
          <input
            id="doc-year"
            type="text"
            value={form.academic_year}
            maxLength={7}
            placeholder="e.g. 2026-27"
            onChange={(e) => set("academic_year", e.target.value)}
            onBlur={() => touch("academic_year")}
            style={inputStyle(!!visibleError("academic_year"))}
            aria-invalid={!!visibleError("academic_year")}
            aria-describedby="doc-year-msg"
          />
          {visibleError("academic_year") && <p id="doc-year-msg" style={errorStyle}>{visibleError("academic_year")}</p>}
        </div>
      </div>

      {/* ---------------- Actions ---------------- */}
      <div style={{ display: "flex", gap: 12, marginTop: 24 }}>
        <button
          type="submit"
          disabled={submitting}
          style={{
            background: "#4f46e5", color: "#fff", border: "none", padding: "10px 20px",
            borderRadius: 8, fontWeight: 600, cursor: submitting ? "default" : "pointer",
            opacity: submitting ? 0.6 : 1,
          }}
        >
          {submitting ? "Uploading..." : "Upload document"}
        </button>
        <button
          type="button"
          onClick={reset}
          disabled={submitting}
          style={{ background: "#f4f4f5", color: "#18181b", border: "none", padding: "10px 20px", borderRadius: 8, fontWeight: 600, cursor: "pointer" }}
        >
          Clear
        </button>
      </div>
    </form>
  );
}
