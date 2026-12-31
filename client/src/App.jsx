import { AudioLines, ListVideo, MonitorPlay } from "lucide-react";
import { useCallback, useRef, useState } from "react";
import AdminDialog from "./components/AdminDialog";
import Alert from "./components/Alert";
import DownloadsDock from "./components/DownloadsDock";
import GitHubIcon from "./components/GitHubIcon";
import Header from "./components/Header";
import PlaylistResult from "./components/PlaylistResult";
import ResultSkeleton from "./components/ResultSkeleton";
import UrlForm from "./components/UrlForm";
import VideoResult from "./components/VideoResult";
import { useAdminLimits } from "./hooks/useAdminLimits";
import { useDownloads } from "./hooks/useDownloads";
import { useTheme } from "./hooks/useTheme";
import { api } from "./lib/api";

const FEATURES = [
  { Icon: MonitorPlay, title: "Up to 4K", text: "MP4 that plays on every device." },
  { Icon: AudioLines, title: "Audio only", text: "MP3, or lossless-copy M4A." },
  { Icon: ListVideo, title: "1,000+ sites", text: "Videos, playlists and direct links." },
];

export default function App() {
  const [theme, setTheme] = useTheme();
  const adminLimits = useAdminLimits();
  const downloads = useDownloads({ maxInFlight: adminLimits?.maxActiveJobs });
  const { setThumbnail } = downloads;
  const [info, setInfo] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const lastLookup = useRef([]);
  const abortRef = useRef(null);

  // No thumbnail at the source: the server makes one, which takes a few
  // seconds, so it fills in later. It's optional, so failures stay silent.
  const loadPreview = async (url, referer, result, signal) => {
    const image = await api.preview(url, referer, signal).then((r) => r.image, () => null);
    if (image) setThumbnail(result, image);
    if (signal.aborted) return;
    setInfo((current) => (current === result ? { ...result, thumbnail: image, preview: null } : current));
  };

  const lookup = useCallback(async (url, referer) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    lastLookup.current = [url, referer];
    setLoading(true);
    setError(null);
    setNotice(null);
    setInfo(null);
    try {
      const result = await api.info(url, referer, ctrl.signal);
      setInfo(result);
      if (result.preview) loadPreview(url, referer, result, ctrl.signal);
    } catch (err) {
      if (!ctrl.signal.aborted) setError({ code: err.code, message: err.message, retryable: err.retryable || err.status >= 500 });
    } finally {
      if (abortRef.current === ctrl) setLoading(false);
    }
  }, []);

  const cancelLookup = () => {
    abortRef.current?.abort();
    setLoading(false);
  };

  const enqueue = (entries) => {
    const { added, skipped } = downloads.add(Array.isArray(entries) ? entries : [entries]);
    if (skipped && !added) setNotice("Already in your downloads.");
    else if (skipped) setNotice(`Added ${added}. ${skipped} already in your downloads.`);
    else setNotice(null);
  };

  return (
    <div className="flex min-h-dvh flex-col">
      <Header theme={theme} onThemeChange={setTheme} />

      {/* Leave room for the fixed downloads dock so it never hides content. */}
      <main className={`mx-auto w-full max-w-3xl flex-1 px-4 sm:px-6 ${downloads.items.length ? "pb-[55vh] sm:pb-40" : "pb-16"}`}>
        <section className={`transition-[padding] duration-300 ${info || loading ? "pt-6 pb-8" : "pt-14 pb-10 sm:pt-24"}`}>
          {!info && !loading && (
            <div className="mb-8 text-center">
              <h1 className="text-3xl font-semibold tracking-tight text-balance sm:text-4xl">Save any video for offline.</h1>
              <p className="mx-auto mt-3 max-w-md text-[15px] text-pretty text-muted">
                Paste a link from YouTube, TikTok, X, Twitch, SoundCloud or 1,000+ other sites. Pick a quality. That's it.
              </p>
            </div>
          )}

          <UrlForm onSubmit={lookup} onCancel={cancelLookup} loading={loading} refused={error?.code === "forbidden"} />

          <div className="mt-4 space-y-3 empty:hidden">
            {error && (
              <Alert
                onDismiss={() => setError(null)}
                action={
                  error.retryable && (
                    <button type="button" onClick={() => lookup(...lastLookup.current)} className="font-semibold underline-offset-2 hover:underline">
                      Retry
                    </button>
                  )
                }
              >
                {error.message}
              </Alert>
            )}
            {notice && <p className="text-center text-sm text-muted">{notice}</p>}
          </div>
        </section>

        {loading && <ResultSkeleton />}

        {info?.type === "video" && (
          <VideoResult
            key={info.id}
            info={info}
            onDownload={enqueue}
            onSave={downloads.save}
            onOpenPlaylist={lookup}
            existing={downloads.byUrl.get(info.url)}
          />
        )}
        {info?.type === "playlist" && <PlaylistResult key={info.id} playlist={info} onDownload={enqueue} byUrl={downloads.byUrl} />}

        {!info && !loading && (
          <ul className="grid gap-3 sm:grid-cols-3">
            {FEATURES.map(({ Icon, title, text }) => (
              <li key={title} className="rounded-xl border border-line bg-surface/60 p-4">
                <Icon className="size-5 text-accent" aria-hidden="true" />
                <p className="mt-3 text-sm font-semibold">{title}</p>
                <p className="mt-0.5 text-sm text-muted">{text}</p>
              </li>
            ))}
          </ul>
        )}
      </main>

      <footer className="flex items-center justify-center gap-2 px-4 pb-6 text-xs text-muted">
        <a
          href="https://github.com/stanleyowen/grabit"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 hover:text-fg"
        >
          <GitHubIcon className="size-4" />
          GitHub
        </a>
        <AdminDialog limits={adminLimits} />
      </footer>

      <DownloadsDock downloads={downloads} />
    </div>
  );
}
