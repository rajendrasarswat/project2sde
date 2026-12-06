import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../lib/api.js';
import { CopyButton, ErrorText, shortHost } from '../components/ui.jsx';

/** Daily clicks as a bar chart drawn in SVG (no charting library needed). */
function DailyChart({ data }) {
  const [hover, setHover] = useState(null);
  const max = Math.max(1, ...data.map((d) => d.count));
  const W = 720;
  const H = 200;
  const pad = { l: 32, b: 22, t: 10 };
  const bw = (W - pad.l) / data.length;
  const ticks = [0, Math.ceil(max / 2), max];
  const label = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
  const every = Math.ceil(data.length / 7);

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Clicks per day">
        {ticks.map((t) => {
          const y = pad.t + (H - pad.t - pad.b) * (1 - t / max);
          return (
            <g key={t}>
              <line x1={pad.l} x2={W} y1={y} y2={y} stroke="#e7e5e4" />
              <text x={pad.l - 6} y={y + 4} textAnchor="end" fontSize="11" fill="#78716c">{t}</text>
            </g>
          );
        })}
        {data.map((d, i) => {
          const h = ((H - pad.t - pad.b) * d.count) / max;
          const x = pad.l + i * bw;
          return (
            <g key={d.day} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={x} y={pad.t} width={bw} height={H - pad.t - pad.b} fill="transparent" />
              <rect
                x={x + bw * 0.15}
                y={H - pad.b - h}
                width={bw * 0.7}
                height={Math.max(h, d.count ? 2 : 0)}
                rx="2"
                fill={hover === i ? '#115e59' : '#0f766e'}
              />
              {i % every === 0 && (
                <text x={x + bw / 2} y={H - 6} textAnchor="middle" fontSize="11" fill="#78716c">{label(d.day)}</text>
              )}
            </g>
          );
        })}
      </svg>
      {hover !== null && (
        <div className="pointer-events-none absolute top-0 rounded-md bg-stone-900 px-2 py-1 text-xs text-white" style={{ left: `${((pad.l + hover * bw) / W) * 100}%` }}>
          {label(data[hover].day)}: {data[hover].count} clicks
        </div>
      )}
    </div>
  );
}

function Breakdown({ title, rows, total, capitalize = false }) {
  return (
    <div className="rounded-xl border border-stone-200 bg-white p-4">
      <h3 className="mb-3 text-sm font-semibold text-stone-700">{title}</h3>
      {rows.length === 0 ? (
        <p className="text-sm text-stone-400">No data yet</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((r) => (
            <li key={r.name} className="text-sm">
              <div className="mb-1 flex justify-between">
                <span className={`truncate ${capitalize ? 'capitalize' : ''}`}>{r.name}</span>
                <span className="text-stone-500">{r.count}</span>
              </div>
              <div className="h-1.5 rounded bg-stone-100">
                <div className="h-1.5 rounded bg-teal-600" style={{ width: `${(r.count / Math.max(total, 1)) * 100}%` }} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function Stats() {
  const { code } = useParams();
  const [range, setRange] = useState(30);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    setError('');
    api(`/links/${code}/stats?days=${range}`)
      .then(setData)
      .catch((e) => setError(e.message));
  }, [code, range]);

  if (error) {
    return (
      <div className="mx-auto max-w-5xl px-4 py-8">
        <ErrorText>{error}</ErrorText>
        <Link to="/dashboard" className="mt-4 inline-block text-teal-700 underline">Back to my links</Link>
      </div>
    );
  }
  if (!data) return <p className="p-10 text-center text-stone-500">Loading analytics…</p>;

  const { link } = data;
  return (
    <div className="mx-auto max-w-5xl px-4 py-8">
      <Link to="/dashboard" className="text-sm text-stone-500 hover:text-stone-800">← My links</Link>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-bold text-teal-800">{shortHost(link.shortUrl)}</h1>
          <a href={link.longUrl} target="_blank" rel="noreferrer" className="block truncate text-sm text-stone-500 hover:underline">
            {link.longUrl}
          </a>
        </div>
        <CopyButton text={link.shortUrl} />
      </div>

      <div className="mt-6 grid gap-3 sm:grid-cols-3">
        {[
          ['Total clicks', data.totalClicks.toLocaleString()],
          [`Last ${data.range} days`, data.clicksInRange.toLocaleString()],
          ['Created', new Date(link.createdAt).toLocaleDateString()],
        ].map(([k, v]) => (
          <div key={k} className="rounded-xl border border-stone-200 bg-white p-4">
            <p className="text-xs uppercase tracking-wide text-stone-500">{k}</p>
            <p className="mt-1 text-2xl font-semibold">{v}</p>
          </div>
        ))}
      </div>

      <div className="mt-4 rounded-xl border border-stone-200 bg-white p-4">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-stone-700">Clicks per day</h2>
          <div className="flex rounded-lg bg-stone-100 p-0.5 text-xs">
            {[7, 30, 90].map((d) => (
              <button
                key={d}
                onClick={() => setRange(d)}
                className={`rounded-md px-3 py-1 ${range === d ? 'bg-white font-medium shadow-sm' : 'text-stone-600'}`}
              >
                {d}d
              </button>
            ))}
          </div>
        </div>
        <DailyChart data={data.daily} />
        <p className="mt-2 text-xs text-stone-400">Clicks are processed in the background and show up within a few seconds.</p>
      </div>

      <div className="mt-4 grid gap-3 md:grid-cols-3">
        <Breakdown title="Top referrers" rows={data.referrers} total={data.clicksInRange} />
        <Breakdown title="Devices" rows={data.devices} total={data.clicksInRange} capitalize />
        <Breakdown title="Browsers" rows={data.browsers} total={data.clicksInRange} />
      </div>
    </div>
  );
}
