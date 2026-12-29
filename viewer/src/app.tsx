import { useState } from 'react';
import { BrowserRouter, Routes, Route, Link, NavLink, Navigate, useLocation } from 'react-router-dom';
import { Gallery } from './pages/gallery';
import { Login } from './pages/login';
import { NotFound } from './pages/notfound';
import { Upload } from './pages/upload';
import { CubeIcon } from './pages/viewer-icons';
import { ViewerPage } from './pages/viewerpage';
import './app.css';
import type { User } from './types/user';

const SESSION_KEY = 'session';

/** The signed-in curator kept from an earlier visit; anything unreadable counts as signed out. */
function savedUser(): User | null {
  try {
    const user = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null');
    return typeof user?.token === 'string' ? user : null;
  } catch {
    return null;
  }
}

function Shell() {
  const [user, setUser] = useState<User | null>(savedUser);
  const { pathname } = useLocation();

  const handleLogin = (signedIn: User) => {
    localStorage.setItem(SESSION_KEY, JSON.stringify(signedIn));
    setUser(signedIn);
  };

  const handleLogout = () => {
    localStorage.removeItem(SESSION_KEY);
    setUser(null);
  };

  return (
    <div className={pathname === '/viewer' ? 'app-container app-container--viewer' : 'app-container'}>
      <header className="header">
        <Link to="/" className="logo" aria-label="Browser-Based Photogrammetry and 3D Model Viewer, home">
          <span className="logo-mark"><CubeIcon /></span>
          <span className="logo-text">
            <span className="logo-sub">Browser-Based</span>
            <span className="logo-title">Photogrammetry and 3D Model Viewer</span>
          </span>
        </Link>

        <nav className="navigation">
          <NavLink to="/" end className="nav-btn">Gallery</NavLink>
          {user && <NavLink to="/upload" className="nav-btn">Upload / Status</NavLink>}
        </nav>

        <div className="user-profile">
          {user ? (
            <>
              <div className="user-info">
                <span className="user-name">{user.name}</span>
                <span className="user-role">{user.role}</span>
              </div>
              <button
                type="button"
                className="avatar"
                aria-label="Log out"
                title={`Log out ${user.name}`}
                onClick={handleLogout}
              >
                {user.initials}
              </button>
            </>
          ) : (
            <Link to="/login" className="nav-btn login-btn">
              Log In
            </Link>
          )}
        </div>
      </header>

      <main>
        <Routes>
          <Route path="/" element={<Gallery user={user} />} />
          <Route path="/collection" element={<Navigate to="/" replace />} />
          <Route path="/login" element={<Login onLogin={handleLogin} />} />
          <Route
            path="/upload"
            element={user ? <Upload user={user} onSignedOut={handleLogout} /> : <Navigate to="/login" replace />}
          />
          <Route path="/viewer" element={<ViewerPage />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </main>
    </div>
  );
}

function App() {
  return (
    <BrowserRouter>
      <Shell />
    </BrowserRouter>
  );
}

export default App;
