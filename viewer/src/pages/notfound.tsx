import { Link } from 'react-router-dom';

export function NotFound() {
  return (
    <section className="not-found">
      <h1>Page not found</h1>
      <p>There is nothing at this address. It may have moved, or the link has a typo.</p>
      <Link to="/" className="nav-btn">Back to the gallery</Link>
    </section>
  );
}
