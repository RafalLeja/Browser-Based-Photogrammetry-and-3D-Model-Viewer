import { useState } from 'react';
import { BrowserRouter, Routes, Route, Link } from 'react-router-dom';
import { Gallery } from './pages/gallery';
import { Login } from './pages/login';
import { Upload } from './pages/upload';
import { ViewerPage } from './pages/viewerpage';
import './app.css';
import type { User } from './types/user';



function App() {
  const [user, setUser] = useState<User | null>(null);

  const handleLogout = () => {
    setUser(null);
  };

  return (
    <BrowserRouter>
      <div className="app-container">
        <header className="header">
          <div className="logo">
            <span className="icon-placeholder">⬡</span> Browser-Based Photogrammetry and 3D Model Viewer
          </div>

          <nav className="navigation">
            <Link to="/" className="nav-btn">Gallery</Link>
            {user && <Link to="/upload" className="nav-btn">Upload / Status</Link>}
          </nav>

          <div className="user-profile">
            {user ? (
              <>
                <div className="user-info">
                  <span className="user-name">{user.name}</span>
                  <span className="user-role">{user.role}</span>
                </div>
                <div className="avatar" title="Click to logout" onClick={handleLogout}>
                  {user.initials}
                </div>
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
            <Route path="/" element={<Gallery />} />
            <Route path="/login" element={<Login onLogin={setUser} />} />
            <Route path="/upload" element={<Upload />} />
            <Route path="/viewer" element={<ViewerPage />} />
          </Routes>
        </main>
      </div>
    </BrowserRouter>
  );
}

export default App;