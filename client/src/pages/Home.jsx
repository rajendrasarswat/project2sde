import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import QRCode from 'qrcode';
import { api } from '../lib/api.js';
import { useAuth } from '../lib/auth.jsx';
import { Button, CopyButton, ErrorText, Input } from '../components/ui.jsx';

function ResultCard({ link }) {
  const [qr, setQr] = useState('');
  useEffect(() => {
    QRCode.toDataURL(link.shortUrl, { margin: 1, width: 220 }).then(setQr);
  }, [link.shortUrl]);

  return (
    <div className="mt-6 flex flex-col gap-5 rounded-2xl border border-teal-200 bg-teal-50/60 p-5 sm:flex-row sm:items-center">
      {qr && <img src={qr} alt={`QR code for ${link.shortUrl}`} className="h-28 w-28 rounded-lg bg-white p-1" />}
      <div className="min-w-0 flex-1">
        <p className="text-xs font-medium uppercase tracking-wide text-teal-800">Your short link</p>
        <a href={link.shortUrl} target="_blank" rel="noreferrer" className="block truncate text-xl font-semibold text-teal-900 hover:underline">
          {link.shortUrl}
        </a>
        <p className="mt-1 truncate text-sm text-stone-500">→ {link.longUrl}</p>
        {link.expiresAt && (
          <p className="mt-1 text-xs text-stone-500">Expires {new Date(link.expiresAt).toLocaleDateString()}</p>
        )}
      </div>
      <div className="flex gap-2">
        <CopyButton text={link.shortUrl} />
        {qr && (
          <a href={qr} download={`${link.code}-qr.png`} className="rounded-lg border border-stone-300 bg-white px-4 py-2 text-sm font-medium hover:bg-stone-100">
            QR
          </a>
        )}
      </div>
    </div>
  );
}

export default function Home() {
  const { user } = useAuth();
  const [url, setUrl] = useState('');
  const [alias, setAlias] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const withScheme = /^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
      const { link } = await api('/links', { method: 'POST', body: { url: withScheme, ...(alias ? { alias } : {}) } });
      setResult(link);
      setUrl('');
      setAlias('');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-14">
      <h1 className="text-center text-4xl font-bold tracking-tight sm:text-5xl">
        Short links, <span className="text-teal-700">real analytics.</span>
      </h1>
      <p className="mx-auto mt-4 max-w-xl text-center text-stone-600">
        Paste a long URL and get a 7-character link. See who clicks it, where they came from and what device they used.
      </p>

      <form onSubmit={submit} className="mt-10 space-y-3 rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
        <div className="flex flex-col gap-3 sm:flex-row">
          <div className="flex-1">
            <Input
              aria-label="Long URL"
              placeholder="https://www.linkedin.com/in/your-profile"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              required
              className="py-3 text-base"
            />
          </div>
          <Button disabled={busy} className="py-3">{busy ? 'Shortening…' : 'Shorten'}</Button>
        </div>
        {user ? (
          <Input
            aria-label="Custom alias"
            placeholder="Custom alias (optional), e.g. my-resume"
            value={alias}
            onChange={(e) => setAlias(e.target.value)}
            pattern="[A-Za-z0-9_\-]{3,30}"
            title="3–30 letters, numbers, - or _"
          />
        ) : (
          <p className="text-xs text-stone-500">
            Anonymous links expire after 30 days. <Link to="/login" className="text-teal-700 underline">Log in</Link> for custom
            aliases, permanent links and click analytics.
          </p>
        )}
        <ErrorText>{error}</ErrorText>
      </form>

      {result && <ResultCard link={result} />}

      <div className="mt-14 grid gap-4 text-sm sm:grid-cols-3">
        {[
          ['Redis-cached redirects', 'Popular links are answered from Redis, so a click does not need a database query.'],
          ['Click analytics', 'Daily clicks, referrers, devices and browsers, processed in the background by a BullMQ worker.'],
          ['Abuse protection', 'Sliding-window rate limits (atomic Lua in Redis) on link creation and redirects.'],
        ].map(([t, d]) => (
          <div key={t} className="rounded-xl border border-stone-200 bg-white p-4">
            <p className="font-semibold">{t}</p>
            <p className="mt-1 text-stone-600">{d}</p>
          </div>
        ))}
      </div>
    </div>
  );
}
