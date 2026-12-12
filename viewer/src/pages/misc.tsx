// Login and the 404 page.
import { useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth';
import { BrandMark } from '../components/layout';
import { Icon } from '../components/icon';
import { EmptyState, Notice, useDocumentTitle } from '../components/ui';
import { safeNext } from '../lib/format';

export function Login() {
  useDocumentTitle('Sign in');
  const { user, login } = useAuth();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const next = safeNext(params.get('next'));

  if (user) return <Navigate to={next} replace />;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try {
      await login(String(data.get('login') ?? ''), String(data.get('password') ?? ''));
      navigate(next, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth">
      <form className="auth-card" onSubmit={submit} aria-describedby={error ? 'login-error' : undefined}>
        <BrandMark />
        <div className="group" style={{ gap: 6 }}>
          <h1>Sign in</h1>
          <p className="muted">Curators sign in to upload photos, edit objects and add notes. Visitors can browse without an account.</p>
        </div>
        <div className="field">
          <label htmlFor="login">Login</label>
          <input id="login" name="login" className="input" autoComplete="username" required autoFocus />
        </div>
        <div className="field">
          <label htmlFor="password">Password</label>
          <input id="password" name="password" className="input" type="password" autoComplete="current-password" required />
        </div>
        {error ? (
          <div id="login-error">
            <Notice kind="danger">{error}</Notice>
          </div>
        ) : null}
        <button type="submit" className="btn btn-block" disabled={busy}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
        <Link to="/collection" className="link-arrow" style={{ justifySelf: 'center', fontSize: 15 }}>
          Browse as a visitor <Icon name="chevronRight" />
        </Link>
      </form>
    </div>
  );
}

export function NotFound() {
  useDocumentTitle('Not found');
  return (
    <div className="page container">
      <EmptyState icon="search" title="This page does not exist" action={<Link to="/" className="btn">Go home</Link>}>
        The link may be old or mistyped.
      </EmptyState>
    </div>
  );
}
