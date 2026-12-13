import { useState } from 'react';
import './login.css';

export function Login() {
    const [isRegister, setIsRegister] = useState(false);

    return (
        <div className="auth-wrapper">
            <div className="auth-card">
                <div className="auth-header">
                    <p className="auth-subtitle">CURATOR ACCESS</p>
                    <h2>{isRegister ? 'Create an account' : 'Welcome back'}</h2>
                    <p className="auth-desc">
                        {isRegister
                            ? 'Register to upload and manage 3D collection records.'
                            : 'Sign in to access your workspace and upload models.'}
                    </p>
                </div>

                <div className="auth-tabs">
                    <button
                        type="button"
                        className={!isRegister ? 'active' : ''}
                        onClick={() => setIsRegister(false)}
                    >
                        Sign In
                    </button>
                    <button
                        type="button"
                        className={isRegister ? 'active' : ''}
                        onClick={() => setIsRegister(true)}
                    >
                        Register
                    </button>
                </div>

                <form className="auth-form" onSubmit={(e) => e.preventDefault()}>
                    {isRegister && (
                        <div className="form-group">
                            <label>FULL NAME</label>
                            <input type="text" placeholder="e.g. Mara Chen" required />
                        </div>
                    )}

                    <div className="form-group">
                        <label>EMAIL ADDRESS</label>
                        <input type="email" placeholder="name@institution.org" required />
                    </div>

                    <div className="form-group">
                        <label>PASSWORD</label>
                        <input type="password" placeholder="••••••••" required />
                    </div>

                    {isRegister && (
                        <div className="form-group">
                            <label>CONFIRM PASSWORD</label>
                            <input type="password" placeholder="••••••••" required />
                        </div>
                    )}

                    <button type="submit" className="auth-submit">
                        {isRegister ? 'Create Account' : 'Sign In'}
                    </button>
                </form>
            </div>
        </div>
    );
}