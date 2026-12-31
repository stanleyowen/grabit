import { ChevronDown, CircleCheck, CircleHelp, LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { setToken } from "../lib/token";

function Help() {
  // Separate, because phones can send a stray mouseleave right after a tap.
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const open = hovered || focused;

  const close = () => {
    setHovered(false);
    setFocused(false);
  };

  return (
    <span className="relative flex" onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}>
      <button
        type="button"
        aria-label="About the token key"
        aria-describedby={open ? "token-help" : undefined}
        onClick={(e) => {
          e.currentTarget.focus(); // Safari doesn't focus clicked buttons
          setFocused(true);
        }}
        onFocus={() => setFocused(true)}
        onBlur={close}
        onKeyDown={(e) => e.key === "Escape" && close()}
        className="rounded-full p-1 text-muted hover:text-fg"
      >
        <CircleHelp className="size-4" aria-hidden="true" />
      </button>
      {open && (
        <span
          id="token-help"
          role="tooltip"
          className="absolute bottom-full left-1/2 z-10 mb-1 w-56 -translate-x-1/2 rounded-lg border border-line bg-surface px-3 py-2 text-xs text-fg shadow-card"
        >
          This token is provided by the project for special use cases.
        </span>
      )}
    </span>
  );
}

/** Optional token key, entered under the link box. Says nothing about what it does. */
export default function TokenForm({ active }) {
  const abortRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => () => abortRef.current?.abort(), []);

  const submit = async (e) => {
    e.preventDefault();
    const token = value.trim();
    if (!token || checking) return;
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setChecking(true);
    setError(null);
    try {
      await api.token(token, ctrl.signal);
      if (ctrl.signal.aborted) return;
      setToken(token);
      setValue("");
      setOpen(false);
    } catch (err) {
      if (ctrl.signal.aborted) return;
      setError(err.message);
    }
    setChecking(false);
  };

  return (
    <div className="mt-1 px-2 text-sm">
      <div className="flex items-center gap-1 text-muted">
        {active ? (
          <>
            <CircleCheck className="size-4 text-ok" aria-hidden="true" />
            <span>Token key added</span>
            <button type="button" onClick={() => setToken(null)} className="ml-1 rounded underline-offset-2 hover:text-fg hover:underline">
              Remove
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-controls="token-panel"
            className="flex items-center gap-1 rounded hover:text-fg"
          >
            <ChevronDown className={`size-4 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" />
            Have a token key?
          </button>
        )}
        <Help />
      </div>

      {open && !active && (
        <form id="token-panel" onSubmit={submit} className="mt-2">
          <div className="flex gap-2">
            <label htmlFor="token" className="sr-only">
              Token key
            </label>
            <input
              id="token"
              type="password"
              autoComplete="current-password"
              maxLength={128}
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value)}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? "token-error" : undefined}
              placeholder="Token key"
              className="min-w-0 flex-1 rounded-xl border border-line bg-surface px-3 py-2.5 text-base outline-none placeholder:text-muted/80 focus:border-line-strong"
            />
            <button
              type="submit"
              disabled={!value.trim() || checking}
              className="flex shrink-0 items-center gap-2 rounded-xl bg-subtle px-4 py-2.5 text-sm font-medium disabled:opacity-40"
            >
              {checking && <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />}
              Apply
            </button>
          </div>
          {error && (
            <p id="token-error" role="alert" className="mt-1.5 text-xs text-danger">
              {error}
            </p>
          )}
        </form>
      )}
    </div>
  );
}
