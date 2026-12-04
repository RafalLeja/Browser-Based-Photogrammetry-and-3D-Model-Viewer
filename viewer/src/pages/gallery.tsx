import { Link } from 'react-router-dom';
import { MODELS_LIST } from '../data/models';

export function Gallery() {
  return (
    <>
      <section className="hero">
        <p className="subtitle">OPEN DIGITAL COLLECTION</p>
        <h1 className="main-title">Objects, preserved in three dimensions.</h1>
        <p className="description">
          Explore high-resolution models from the collection. Rotate, inspect, and discover each object from every angle.
        </p>
      </section>

      <section className="filters-section">
        <div className="search-box">
          <label>SEARCH COLLECTION</label>
          <div className="input-wrapper">
            <input type="text" placeholder="Search by title, type, or period" />
          </div>
        </div>

        <div className="sort-box">
          <label>SORT BY</label>
          <select>
            <option>Newest added</option>
          </select>
        </div>
      </section>

      <div className="grid-header">
        <span className="item-count">{MODELS_LIST.length} objects</span>
        <span className="view-mode">Interactive 3D records</span>
      </div>

      <section className="items-grid">
        {MODELS_LIST.map((item) => (
          <Link
            to={`/viewer?model=${encodeURIComponent(item.id)}`}
            key={item.id}
            style={{ textDecoration: 'none', color: 'inherit' }}
          >
            <div className="card">
              <div className="card-image-placeholder" style={{ position: 'relative', overflow: 'hidden' }}>
                {item.thumbnail && (
                  <img
                    src={item.thumbnail}
                    alt={item.title}
                    loading="lazy"
                    style={{
                      width: '100%',
                      height: '100%',
                      objectFit: 'cover',
                      display: 'block',
                    }}
                  />
                )}

                <div className="tags" style={{ position: 'absolute', top: '12px', left: '12px', zIndex: 1 }}>
                  {item.tags.map((tag) => (
                    <span key={tag} className="tag">
                      {tag}
                    </span>
                  ))}
                </div>
              </div>

              <div className="card-info">
                <h3 className="card-title">{item.title}</h3>
                <p className="card-date">{item.date}</p>
              </div>
            </div>
          </Link>
        ))}
      </section>
    </>
  );
}