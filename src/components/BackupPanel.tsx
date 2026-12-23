import { useState } from "react";
import type { BackupSummary } from "../types";
import { useStore } from "../store";

function saveFile(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** The owner's own copies of the whole ledger. */
export function BackupPanel() {
  const { getToken, session } = useStore();
  const [backups, setBackups] = useState<BackupSummary[] | null>(null);
  const [showing, setShowing] = useState(false);
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState<{ text: string; failed?: boolean } | null>(null);
  if (session.role !== "owner" || !getToken) return null;

  async function request(query: string): Promise<Response> {
    const token = await getToken?.();
    if (!token) throw new Error("Sign in again to open backups.");
    const response = await fetch(`/api/backups${query}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
    if (response.ok) return response;
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error ?? "Backups are temporarily unavailable.");
  }

  async function run(action: () => Promise<string | null>) {
    setWorking(true);
    setMessage(null);
    try {
      const text = await action();
      setMessage(text ? { text } : null);
    } catch (error) {
      const offline = error instanceof TypeError;
      setMessage({ text: offline ? "Connect to the internet to open backups." : error instanceof Error ? error.message : "Backups are temporarily unavailable.", failed: true });
    } finally {
      setWorking(false);
    }
  }

  const download = (copy: string, date: string) => run(async () => {
    const response = await request(`?copy=${copy}`);
    saveFile(await response.blob(), `fairshare-backup-${date.slice(0, 16).replace(":", "")}.json`);
    return "Backup downloaded. It lists everyone’s costs, so keep it private.";
  });

  return (
    <section className="backup-panel" aria-labelledby="backup-title">
      <h3 id="backup-title">Backups</h3>
      <p>The first change in each hour keeps a copy of everything as it was before. Copies stay for at least 14 days. Receipt photos aren’t included.</p>
      <div className="held-change-actions">
        <button className="btn btn-secondary" type="button" disabled={working} onClick={() => void download("now", new Date().toISOString())}>Download a copy</button>
        <button className="btn btn-secondary" type="button" aria-disabled={working} aria-expanded={showing} onClick={() => {
          if (working) return;
          if (showing) return setShowing(false);
          void run(async () => {
            const list = (await (await request("")).json() as { backups: BackupSummary[] }).backups;
            setBackups(list);
            setShowing(list.length > 0);
            return list.length ? null : "No earlier copies yet. The first is made with the next change.";
          });
        }}>{showing ? "Hide earlier copies" : "Show earlier copies"}</button>
      </div>
      {message && <p role={message.failed ? "alert" : "status"} className={message.failed ? "form-error" : undefined}>{message.text}</p>}
      {showing && backups && (
        <ul className="backup-list" aria-label="Earlier copies">
          {backups.map((backup) => {
            const when = new Date(backup.savedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
            return (
              <li key={backup.slot}>
                <span>Before {when}</span>
                <button className="btn btn-secondary" type="button" disabled={working} aria-label={`Download the copy from before ${when}`} onClick={() => void download(String(backup.slot), backup.savedAt)}>Download</button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
