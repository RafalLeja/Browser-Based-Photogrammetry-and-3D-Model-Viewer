import { useState, type SubmitEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import type { User } from '../types/user';
import './login.css';

interface LoginProps {
  onLogin: (user: User) => void;
}

export function Login({ onLogin }: LoginProps) {
  const [isRegister, setIsRegister] = useState(false);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  const navigate = useNavigate();

  const handleSubmit = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);

    const endpoint = isRegister ? '/api/register' : '/api/login';
    const payload = isRegister
      ? { name, email, password }
      : { email, password };

    try {
      const response = await fetch(`http://localhost:8000${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      // An error page from a proxy or a crashed server is not JSON.
      const data = await response.json().catch(() => null);

      if (!response.ok) {
        setError(typeof data?.detail === 'string' ? data.detail : `Sign-in failed (HTTP ${response.status}).`);
        return;
      }

      onLogin(data as User);
      navigate('/');
    } catch {
      setError('Network error. Please try again later.');
    }
  };

  return (
    <div className="login-container">
      <h2>{isRegister ? 'Create Curator Account' : 'Curator Login'}</h2>

      <form onSubmit={handleSubmit} className="login-form">
        {isRegister && (
          <div className="form-group">
            <label htmlFor="name">Full Name</label>
            <input
              id="name"
              type="text"
              placeholder="e.g. Mara Chen"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>
        )}

        <div className="form-group">
          <label htmlFor="email">Email</label>
          <input
            id="email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        </div>

        <div className="form-group">
          <label htmlFor="password">Password</label>
          <input
            id="password"
            type="password"
            minLength={6}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </div>

        {error && <p className="error-message">{error}</p>}

        <button type="submit" className="nav-btn">
          {isRegister ? 'Register' : 'Log In'}
        </button>
      </form>

      <div className="auth-switch">
        <span>
          {isRegister ? 'Already have an account? ' : "Don't have an account? "}
        </span>
        <button
          type="button"
          className="link-btn"
          onClick={() => {
            setIsRegister(!isRegister);
            setError(null);
          }}
        >
          {isRegister ? 'Log In' : 'Register'}
        </button>
      </div>
    </div>
  );
}