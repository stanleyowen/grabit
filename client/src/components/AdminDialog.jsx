import { LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { setAdminKey } from "../lib/admin";
import { api } from "../lib/api";
import { formatBytes } from "../lib/format";

const BUTTON = "rounded-xl px-4 py-2.5 text-sm font-semibold transition-opacity hover:opacity-90 disabled:opacity-30";

/** Footer button and dialog for the operator's key, which raises the download limits. */
export default function AdminDialog({ limits }) {
  const dialogRef = useRef(null);
  const abortRef = useRef(null);
  const [value, setValue] = useState("");
  const [error, setError] = useState(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => () => abortRef.current?.abort(), []);

  const reset = () => {
    abortRef.current?.abort();
    setValue("");
    setError(null);
    setChecking(false);
  };

  const open = () => {
    reset();
    dialogRef.current?.showModal();
  };

  // The close event arrives late: by then the dialog may be open again.
  const onClose = () => {
    if (!dialogRef.current?.open) reset();
  };

  const submit = async (e) => {
    e.preventDefault();
    const key = value.trim();
    if (!key || checking) return;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setChecking(true);
    setError(null);
    try {
      await api.admin(key, ctrl.signal);
      if (ctrl.signal.aborted) return;
      setAdminKey(key);
      dialogRef.current?.close();
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setError(err.message);
      setChecking(false);
    }
  };

  return (
    <>
      <button type="button" onClick={open} className="rounded-md px-1.5 py-1 hover:text-fg">
        {limits ? "Admin: on" : "Admin"}
      </button>

      <dialog
        ref={dialogRef}
        onClose={onClose}
        aria-labelledby="admin-title"
        className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-2xl border border-line bg-surface p-5 text-left text-fg shadow-dock backdrop:bg-black/50"
      >
        <h2 id="admin-title" className="text-base font-semibold">
          {limits ? "Admin limits are on" : "Admin key"}
        </h2>

        {limits ? (
          <>
            <p className="mt-2 text-sm text-muted">
              In this browser: files up to {formatBytes(limits.maxFileBytes)}, {limits.maxActiveJobs} downloads at once and playlists up to{" "}
              {limits.playlistLimit} videos.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setAdminKey(null);
                  dialogRef.current?.close();
                }}
                className={`${BUTTON} bg-subtle`}
              >
                Remove key
              </button>
              <button type="button" onClick={() => dialogRef.current?.close()} className={`${BUTTON} bg-fg text-bg`}>
                Done
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={submit}>
            <label htmlFor="admin-key" className="mt-2 block text-sm text-muted">
              Raises the download limits in this browser. Don't use it on a shared computer.
            </label>
            <input
              id="admin-key"
              type="password"
              autoComplete="current-password"
              maxLength={128}
              required
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? "admin-error" : undefined}
              className="mt-3 w-full rounded-xl border border-line bg-bg px-3 py-2.5 text-base outline-none focus:border-line-strong"
            />
            {error && (
              <p id="admin-error" role="alert" className="mt-2 text-sm text-danger">
                {error}
              </p>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button type="button" onClick={() => dialogRef.current?.close()} className={`${BUTTON} bg-subtle`}>
                Cancel
              </button>
              <button type="submit" disabled={!value.trim() || checking} className={`${BUTTON} flex items-center gap-2 bg-fg text-bg`}>
                {checking && <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />}
                Turn on
              </button>
            </div>
          </form>
        )}
      </dialog>
    </>
  );
}
