import { useState } from 'react';
import { Navigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../lib/auth.jsx';
import { Button, ErrorText, Input } from '../components/ui.jsx';

export default function AuthPage() {
  const { user, login, register } = useAuth();
  const [params] = useSearchParams();
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  if (user) return <Navigate to={params.get('next') || '/dashboard'} replace />;
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      if (mode === 'login') await login(form.email, form.password);
      else await register(form.name, form.email, form.password);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-sm px-4 py-16">
      <h1 className="mb-6 text-center text-2xl font-bold">{mode === 'login' ? 'Welcome back' : 'Create your account'}</h1>
      <form onSubmit={submit} className="space-y-4 rounded-2xl border border-stone-200 bg-white p-6 shadow-sm">
        {mode === 'register' && <Input label="Name" value={form.name} onChange={set('name')} required minLength={2} />}
        <Input label="Email" type="email" value={form.email} onChange={set('email')} required autoComplete="email" />
        <Input
          label="Password"
          type="password"
          value={form.password}
          onChange={set('password')}
          required
          minLength={mode === 'register' ? 8 : 1}
          hint={mode === 'register' ? 'At least 8 characters' : undefined}
          autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
        />
        <ErrorText>{error}</ErrorText>
        <Button className="w-full" disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Log in' : 'Sign up'}</Button>
        <p className="text-center text-sm text-stone-500">
          {mode === 'login' ? 'New here?' : 'Already have an account?'}{' '}
          <button type="button" className="font-medium text-teal-700 hover:underline" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
            {mode === 'login' ? 'Create an account' : 'Log in'}
          </button>
        </p>
      </form>
    </div>
  );
}
