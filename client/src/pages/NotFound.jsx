import { Link, useLocation } from 'react-router-dom';

export default function NotFound() {
  const { pathname } = useLocation();
  return (
    <div className="mx-auto max-w-md px-4 py-24 text-center">
      <p className="text-6xl font-bold text-teal-700">404</p>
      <h1 className="mt-4 text-xl font-semibold">This link doesn’t exist</h1>
      <p className="mt-2 text-stone-500">
        <code className="rounded bg-stone-100 px-1.5 py-0.5">{pathname}</code> may have expired, been paused by its owner, or never existed.
      </p>
      <Link to="/" className="mt-6 inline-block rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white hover:bg-teal-800">
        Create a short link
      </Link>
    </div>
  );
}
