"use client";

import { useEffect, useRef, useState } from "react";
import { api, errorText, type Account, type Attachment, type AttachmentKind } from "@/lib/api";
import type { AttachmentChoice, Draft } from "@/lib/draft";
import { formatBytes } from "@/lib/format";
import { Alert, Button, cx, Field, Input, ProgressBar, Segmented, Step, Textarea, useNotifications } from "./ui";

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

export function ComposePanel({
  draft,
  onChange,
  account,
}: {
  draft: Draft;
  onChange: (patch: Partial<Draft>) => void;
  account: Account | null;
}) {
  const subjectRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const lastFocused = useRef<"subject" | "body">("body");

  function insertPlaceholder(tag: string) {
    const field = lastFocused.current;
    const el = field === "subject" ? subjectRef.current : bodyRef.current;
    if (!el) return;
    const value = field === "subject" ? draft.subject : draft.body;
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? start;
    onChange({ [field]: value.slice(0, start) + tag + value.slice(end) });
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + tag.length, start + tag.length);
    });
  }

  return (
    <Step number={3} title="Email" description="Placeholders are filled in from each row of your spreadsheet.">
      <div className="space-y-4">
        <Field label="Subject">
          <Input
            ref={subjectRef}
            value={draft.subject}
            maxLength={250}
            onFocus={() => (lastFocused.current = "subject")}
            onChange={(e) => onChange({ subject: e.target.value })}
            placeholder="Quick idea for {{business_name}}"
          />
        </Field>

        <div>
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-medium text-zinc-700">Body</span>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-zinc-500">Insert:</span>
              {PLACEHOLDERS.map((p) => (
                <button
                  key={p.tag}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => insertPlaceholder(p.tag)}
                  className="rounded-md border border-zinc-200 bg-zinc-50 px-2 py-0.5 font-mono text-xs text-indigo-700 hover:border-indigo-300 hover:bg-indigo-50"
                  title={`Insert ${p.label}`}
                >
                  {p.tag}
                </button>
              ))}
            </div>
          </div>
          <Textarea
            ref={bodyRef}
            rows={12}
            value={draft.body}
            onFocus={() => (lastFocused.current = "body")}
            onChange={(e) => onChange({ body: e.target.value })}
          />
          <p className="mt-1 text-xs text-zinc-500">
            Plain text; links are made clickable. Use a fallback for empty cells like{" "}
            <code className="rounded bg-zinc-100 px-1">{"{{business_name|there}}"}</code>.
          </p>
        </div>

        <AttachmentPicker draft={draft} onChange={onChange} />

        <TestEmail draft={draft} account={account} />
      </div>
    </Step>
  );
}

function AttachmentPicker({ draft, onChange }: { draft: Draft; onChange: (patch: Partial<Draft>) => void }) {
  const { confirm, toast } = useNotifications();
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const kind = draft.attachmentChoice === "none" ? null : draft.attachmentChoice;

  useEffect(() => {
    api.attachments
      .list()
      .then((list) => {
        setAttachments(list);
        // Drop a remembered attachment that no longer exists on the server.
        if (draft.attachment && !list.some((a) => a.id === draft.attachment?.id)) onChange({ attachment: null });
      })
      .catch((err) => setError(errorText(err)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function choose(choice: AttachmentChoice) {
    const keep = draft.attachment?.kind === choice ? draft.attachment : null;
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
      if (draft.attachment?.id === attachment.id) onChange({ attachment: null });
      toast(`${attachment.originalName} was deleted.`, "success");
    } catch (err) {
      setError(errorText(err));
    }
  }

  const options = kind ? attachments.filter((a) => a.kind === kind) : [];

  return (
    <div className="space-y-3 rounded-lg border border-zinc-200 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-sm font-medium text-zinc-700">Attachment</span>
        <Segmented
          value={draft.attachmentChoice}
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
                    "flex items-center gap-3 rounded-lg border px-3 py-2",
                    draft.attachment?.id === a.id ? "border-indigo-500 bg-indigo-50/60" : "border-zinc-200",
                  )}
                >
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                    <input
                      type="radio"
                      name="attachment"
                      checked={draft.attachment?.id === a.id}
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
          {!draft.attachment && progress === null && (
            <p className="text-xs text-amber-700">Pick or upload a {kind} — or switch to “None”.</p>
          )}
        </>
      )}
      {error && <Alert tone="danger">{error}</Alert>}
    </div>
  );
}

function TestEmail({ draft, account }: { draft: Draft; account: Account | null }) {
  const [to, setTo] = useState("");
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<{ tone: "success" | "danger"; text: string } | null>(null);
  const recipient = to.trim() || account?.email || "";

  async function send() {
    if (!account) return;
    setSending(true);
    setResult(null);
    try {
      await api.campaigns.sendTest({
        accountId: account.id,
        to: recipient,
        subject: draft.subject,
        body: draft.body,
        attachmentId: draft.attachmentChoice === "none" ? null : (draft.attachment?.id ?? null),
      });
      setResult({ tone: "success", text: `Test email sent to ${recipient}. Placeholders use “Sample Business” / “Sample City”.` });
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
        <Input
          type="email"
          value={to}
          onChange={(e) => setTo(e.target.value)}
          placeholder={account?.email ?? "you@example.com"}
          className="w-64"
          aria-label="Test recipient"
        />
        <Button onClick={send} busy={sending} disabled={!account || !recipient || !draft.subject.trim() || !draft.body.trim()}>
          Send test
        </Button>
      </div>
      {result && <Alert tone={result.tone}>{result.text}</Alert>}
    </div>
  );
}
