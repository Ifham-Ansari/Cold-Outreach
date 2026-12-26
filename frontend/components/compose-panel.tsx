"use client";

import { useEffect, useRef, useState } from "react";
import { api, errorText, type Account, type Attachment, type AttachmentKind, type FileProgress } from "@/lib/api";
import type { AttachmentChoice, StepContent } from "@/lib/draft";
import { formatBytes } from "@/lib/format";
import { Alert, Button, cx, Field, Input, ProgressBar, Segmented, selectClass, Textarea, useNotifications } from "./ui";

const PLACEHOLDERS = [
  { tag: "{{business_name}}", label: "Business name" },
  { tag: "{{location}}", label: "Location" },
  { tag: "{{email}}", label: "Email" },
];

/** Gmail/Zoho allow ~25 MB per message; base64 encoding adds a third. Matches the backend limit. */
const MAX_ATTACHMENT_BYTES = 18 * 1024 * 1024;

const ACCEPT: Record<AttachmentKind, string> = {
  document: ".pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.txt,.rtf,.odt",
  video: ".mp4,.mov,.webm,.m4v,.avi,.mkv",
};

/** Subject and body, with buttons that insert a spreadsheet column's placeholder. */
export function TemplateFields({
  content,
  onChange,
  columns,
  subjectPlaceholder = "Quick idea for {{business_name}}",
  subjectOptional = false,
}: {
  content: Pick<StepContent, "subject" | "body">;
  onChange: (patch: Partial<StepContent>) => void;
  /** Header row of the spreadsheet(s); each column becomes a placeholder. */
  columns: string[];
  subjectPlaceholder?: string;
  subjectOptional?: boolean;
}) {
  const subjectRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const [field, setField] = useState<"subject" | "body">("body");
  const placeholders = [
    ...PLACEHOLDERS,
    ...columns
      .map((column) => ({ tag: `{{${placeholderKey(column)}}}`, label: column }))
      .filter((placeholder, index, all) => all.findIndex((p) => p.tag === placeholder.tag) === index)
      .filter((placeholder) => !PLACEHOLDERS.some((existing) => existing.tag === placeholder.tag)),
  ];

  function insertPlaceholder(tag: string) {
    const el = field === "subject" ? subjectRef.current : bodyRef.current;
    if (!el) return;
    const value = field === "subject" ? content.subject : content.body;
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? start;
    onChange({ [field]: value.slice(0, start) + tag + value.slice(end) });
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + tag.length, start + tag.length);
    });
  }

  return (
    <>
      <Field label={subjectOptional ? "Subject (optional)" : "Subject"}>
        <Input
          ref={subjectRef}
          value={content.subject}
          maxLength={250}
          onFocus={() => setField("subject")}
          onChange={(e) => onChange({ subject: e.target.value })}
          placeholder={subjectPlaceholder}
        />
      </Field>

      <div>
        <div className="mb-3 space-y-1.5">
          <p className="text-xs text-zinc-600">
            Insert into <strong>{field === "subject" ? "Subject" : "Body"}</strong> · Click either field to change where a placeholder goes.
          </p>
          <div className="flex flex-wrap items-center gap-1.5">
            {placeholders.map((p) => (
              <button
                key={p.tag}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => insertPlaceholder(p.tag)}
                className="rounded-md border border-zinc-200 bg-zinc-50 px-2 py-0.5 font-mono text-xs text-indigo-700 transition-[background-color,border-color] duration-150 hover:border-indigo-300 hover:bg-indigo-50 active:translate-y-px"
                title={`Insert ${p.label}`}
              >
                {p.tag}
              </button>
            ))}
          </div>
          {placeholders.some((p) => p.tag === "{{subject}}") && placeholders.some((p) => p.tag === "{{email_body}}") && (
            <p className="text-xs text-zinc-500">
              To use each lead’s written email, put <code>{"{{subject}}"}</code> in Subject and <code>{"{{email_body}}"}</code> in Body.
            </p>
          )}
        </div>
        <Field label="Body">
          <Textarea
            ref={bodyRef}
            rows={12}
            value={content.body}
            onFocus={() => setField("body")}
            onChange={(e) => onChange({ body: e.target.value })}
          />
        </Field>
        <p className="mt-1 text-xs text-zinc-500">
          Links in plain text become clickable. Use a fallback for empty cells like{" "}
          <code className="rounded-md bg-zinc-100 px-1.5 py-0.5 font-mono text-[0.8em] text-zinc-700">{"{{business_name|there}}"}</code>.
        </p>
      </div>
    </>
  );
}

function placeholderKey(column: string) {
  return column.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

export function AttachmentPicker({ content, onChange }: { content: StepContent; onChange: (patch: Partial<StepContent>) => void }) {
  const { confirm, toast } = useNotifications();
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const kind = content.attachmentChoice === "none" ? null : content.attachmentChoice;

  useEffect(() => {
    api.attachments
      .list()
      .then((list) => {
        setAttachments(list);
        // Drop a remembered attachment that no longer exists on the server.
        if (content.attachment && !list.some((a) => a.id === content.attachment?.id)) onChange({ attachment: null });
      })
      .catch((err) => setError(errorText(err)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function choose(choice: AttachmentChoice) {
    const keep = content.attachment?.kind === choice ? content.attachment : null;
    onChange({ attachmentChoice: choice, attachment: choice === "none" ? null : keep });
    setError(null);
  }

  async function upload(file: File) {
    setError(null);
    if (file.size > MAX_ATTACHMENT_BYTES) {
      setError(`That file is ${formatBytes(file.size)}. Keep attachments under 18 MB so Gmail and Zoho accept the email.`);
      return;
    }
    setProgress(0);
    try {
      const attachment = await api.attachments.upload(file, setProgress);
      setAttachments((list) => [attachment, ...list]);
      onChange({ attachment, attachmentChoice: attachment.kind });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setProgress(null);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  async function remove(attachment: Attachment) {
    if (!(await confirm({ title: "Delete attachment?", description: `Delete ${attachment.originalName} from the server?`, confirmLabel: "Delete", tone: "danger" }))) return;
    try {
      await api.attachments.remove(attachment.id);
      setAttachments((list) => list.filter((a) => a.id !== attachment.id));
      if (content.attachment?.id === attachment.id) onChange({ attachment: null });
      toast(`${attachment.originalName} was deleted.`, "success");
    } catch (err) {
      setError(errorText(err));
    }
  }

  const options = kind ? attachments.filter((a) => a.kind === kind) : [];

  return (
    <div className="space-y-3 rounded-xl border border-zinc-200 bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-sm font-medium text-zinc-700">Attachment</span>
        <Segmented
          value={content.attachmentChoice}
          onChange={choose}
          options={[
            { value: "none", label: "None" },
            { value: "document", label: "Document" },
            { value: "video", label: "Video" },
          ]}
        />
      </div>

      {kind && (
        <>
          <input
            ref={fileInput}
            type="file"
            accept={ACCEPT[kind]}
            className="hidden"
            onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])}
          />
          {options.length > 0 && (
            <ul className="space-y-1.5">
              {options.map((a) => (
                <li
                  key={a.id}
                  className={cx(
                    "flex items-center gap-3 rounded-lg border px-3 py-2.5 transition-colors duration-150",
                    content.attachment?.id === a.id ? "border-indigo-300 bg-indigo-50/70" : "border-zinc-200 hover:border-zinc-300",
                  )}
                >
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                    <input
                      type="radio"
                      name="attachment"
                      checked={content.attachment?.id === a.id}
                      onChange={() => onChange({ attachment: a })}
                      className="size-4 accent-indigo-600"
                    />
                    <span className="min-w-0 truncate text-sm text-zinc-800">{a.originalName}</span>
                    <span className="shrink-0 text-xs text-zinc-500">{formatBytes(a.size)}</span>
                  </label>
                  <Button size="sm" variant="ghost" onClick={() => remove(a)}>
                    Delete
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button variant={options.length ? "secondary" : "primary"} busy={progress !== null} onClick={() => fileInput.current?.click()}>
              Upload {kind === "video" ? "video" : "document"}
            </Button>
            <span className="text-xs text-zinc-500">
              {kind === "video" ? "MP4, MOV or WEBM" : "PDF, Word, PowerPoint or Excel"} · up to 18 MB · upload once, reuse for every batch
            </span>
          </div>
          {progress !== null && (
            <div className="flex items-center gap-3">
              <ProgressBar value={progress} className="flex-1" />
              <span className="text-xs tabular-nums text-zinc-500">{Math.round(progress * 100)}%</span>
            </div>
          )}
          {!content.attachment && progress === null && (
            <p className="text-xs text-amber-700">Pick or upload a {kind} — or switch to “None”.</p>
          )}
        </>
      )}
      {error && <Alert tone="danger">{error}</Alert>}
    </div>
  );
}

/** Sends the email to one address, filled in from a real lead: the first in `listId`, or in the sender's first lead file. */
export function TestEmail({ content, account, listId, files = [], subjectOptional = false }: {
  content: StepContent;
  account: Account | null;
  listId?: string;
  files?: Pick<FileProgress, "id" | "fileName">[];
  subjectOptional?: boolean;
}) {
  const [selectedFile, setSelectedFile] = useState("");
  const sampleId = listId ?? files.find((file) => file.id === selectedFile)?.id ?? files[0]?.id;
  const [to, setTo] = useState("");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const recipient = to.trim() || account?.email || "";

  async function send() {
    if (!account) return;
    setSending(true);
    setResult(null);
    try {
      const { sample } = await api.campaigns.sendTest({
        accountId: account.id,
        to: recipient,
        subject: content.subject,
        body: content.body,
        attachmentId: content.attachmentChoice === "none" ? null : (content.attachment?.id ?? null),
        listId: sampleId ?? null,
      });
      setResult({
        tone: "success",
        text: sample
          ? `Test email sent to ${recipient}. Placeholders were filled in from row ${sample.row} of ${sample.fileName}${sample.name ? ` (${sample.name})` : ""}.`
          : `Test email sent to ${recipient}. There is no lead file for this sender yet, so placeholders use “Sample Business” / “Sample City” and other columns are left as they are.`,
      });
    } catch (err) {
      setResult({ tone: "danger", text: errorText(err) });
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-zinc-700">Send a test first</span>
        {files.length > 1 && (
          <select
            className={cx(selectClass, "max-w-56")}
            aria-label="Lead file for test email"
            value={sampleId}
            onChange={(e) => {
              setSelectedFile(e.target.value);
              setResult(null);
            }}
          >
            {files.map((file) => <option key={file.id} value={file.id}>{file.fileName}</option>)}
          </select>
        )}
        <Input
          type="email"
          value={to}
          onChange={(e) => setTo(e.target.value)}
          placeholder={account?.email ?? "you@example.com"}
          className="w-64"
          aria-label="Test recipient"
        />
        <Button onClick={send} busy={sending} disabled={!account || !recipient || (!subjectOptional && !content.subject.trim()) || !content.body.trim()}>
          Send test
        </Button>
      </div>
      {result && <Alert tone={result.tone}>{result.text}</Alert>}
    </div>
  );
}
