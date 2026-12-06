import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api.js';
import { Button, CopyButton, ErrorText, Input, shortHost, timeAgo } from '../components/ui.jsx';

function LinkRow({ link, onChange, onDelete }) {
  const [busy, setBusy] = useState(false);
  const expired = link.expiresAt && new Date(link.expiresAt) < new Date();

  async function toggle() {
    setBusy(true);
    try {
      const { link: updated } = await api(`/links/${link.code}`, { method: 'PATCH', body: { disabled: !link.disabled } });
      onChange(updated);
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className="flex flex-col gap-3 rounded-xl border border-stone-200 bg-white p-4 sm:flex-row sm:items-center">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <a href={link.shortUrl} target="_blank" rel="noreferrer" className="truncate font-semibold text-teal-800 hover:underline">
            {shortHost(link.shortUrl)}
          </a>
          {link.disabled && <span className="rounded bg-stone-200 px-1.5 py-0.5 text-xs text-stone-600">paused</span>}
          {expired && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-800">expired</span>}
        </div>
        <p className="truncate text-sm text-stone-500">{link.title || link.longUrl}</p>
      </div>
      <Link to={`/stats/${link.code}`} className="text-right text-sm sm:w-28">
        <span className="block text-lg font-semibold">{link.clicks.toLocaleString()}</span>
        <span className="text-xs text-stone-500">clicks · {timeAgo(link.lastClickedAt)}</span>
      </Link>
      <div className="flex gap-1">
        <CopyButton text={link.shortUrl} />
        <Link to={`/stats/${link.code}`} className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm font-medium hover:bg-stone-100">
          Stats
        </Link>
        <Button variant="ghost" onClick={toggle} disabled={busy}>{link.disabled ? 'Resume' : 'Pause'}</Button>
        <Button variant="danger" onClick={() => onDelete(link)}>Delete</Button>
      </div>
    </li>
  );
}

export default function Dashboard() {
  const [links, setLinks] = useState([]);
  const [cursor, setCursor] = useState(null);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async (q, after) => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ limit: '20', ...(q ? { q } : {}), ...(after ? { cursor: after } : {}) });
      const data = await api(`/links?${params}`);
      setLinks((prev) => (after ? [...prev, ...data.links] : data.links));
      setCursor(data.nextCursor);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => load(query), 250); // debounce search
    return () => clearTimeout(t);
  }, [query, load]);

  async function remove(link) {
    if (!window.confirm(`Delete ${shortHost(link.shortUrl)}? Its analytics are deleted too.`)) return;
    await api(`/links/${link.code}`, { method: 'DELETE' });
    setLinks((ls) => ls.filter((l) => l.code !== link.code));
  }

  const total = links.reduce((n, l) => n + l.clicks, 0);

  return (
    <div className="mx-auto max-w-5xl px-4 py-8">
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">My links</h1>
          <p className="text-sm text-stone-500">{links.length} shown · {total.toLocaleString()} clicks</p>
        </div>
        <div className="flex gap-2">
          <Input placeholder="Search links…" value={query} onChange={(e) => setQuery(e.target.value)} />
          <Link to="/" className="whitespace-nowrap rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800">
            + New link
          </Link>
        </div>
      </div>
      <ErrorText>{error}</ErrorText>
      {!loading && links.length === 0 ? (
        <p className="rounded-xl border border-dashed border-stone-300 p-10 text-center text-stone-500">
          {query ? 'No links match your search.' : 'No links yet. Shorten your first URL from the home page.'}
        </p>
      ) : (
        <ul className="space-y-2">
          {links.map((l) => (
            <LinkRow
              key={l.code}
              link={l}
              onChange={(u) => setLinks((ls) => ls.map((x) => (x.code === u.code ? u : x)))}
              onDelete={remove}
            />
          ))}
        </ul>
      )}
      {cursor && (
        <div className="mt-4 text-center">
          <Button variant="secondary" disabled={loading} onClick={() => load(query, cursor)}>
            {loading ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      )}
    </div>
  );
}
