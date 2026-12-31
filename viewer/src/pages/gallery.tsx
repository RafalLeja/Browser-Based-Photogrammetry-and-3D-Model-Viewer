import { useEffect, useState, type MouseEvent } from 'react';
import { Link } from 'react-router-dom';
import { MODELS_LIST } from '../data/models';
import type { User } from '../types/user';
import './gallery.css';

interface GalleryProps {
  user: User | null;
}

interface GalleryModel {
  id: string;
  title: string;
  date: string;
  thumbnail?: string;
  modelUrl?: string;
  tags: string[];
  isFromDb?: boolean;
}

type SortOption = 'newest' | 'name-asc' | 'name-desc';

const DELETED_STATIC_KEY = 'deleted_static_models';

function getDeletedStaticIds(): string[] {
  try {
    const raw = localStorage.getItem(DELETED_STATIC_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export function Gallery({ user }: GalleryProps) {
  const [models, setModels] = useState<GalleryModel[]>(() => {
    const deletedIds = getDeletedStaticIds();
    return MODELS_LIST.filter((m) => !deletedIds.includes(m.id));
  });
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortOption>('newest');
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    fetch('http://localhost:8000/api/models')
      .then((res) => {
        if (!res.ok) throw new Error('Failed to fetch models');
        return res.json();
      })
      .then((dbModels: GalleryModel[]) => {
        const taggedDbModels = dbModels.map((m) => ({ ...m, isFromDb: true }));
        const deletedIds = getDeletedStaticIds();
        const visibleStaticModels = MODELS_LIST.filter((m) => !deletedIds.includes(m.id));
        setModels([...taggedDbModels, ...visibleStaticModels]);
      })
      .catch((err) => {
        console.error('Error loading models:', err);
      })
      .finally(() => {
        setIsLoading(false);
      });
  }, []);

  const handleDelete = async (e: MouseEvent<HTMLButtonElement>, model: GalleryModel) => {
    e.preventDefault();
    e.stopPropagation();

    const confirmed = window.confirm(`Are you sure you want to delete the model "${model.title}"?`);
    if (!confirmed) return;

    try {
      if (model.isFromDb) {
        const res = await fetch(`http://localhost:8000/api/models/${encodeURIComponent(model.id)}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${user?.token}` },
        });

        if (!res.ok) {
          throw new Error('Error occured while deleting model.');
        }
      } else {
        const deletedIds = getDeletedStaticIds();
        if (!deletedIds.includes(model.id)) {
          localStorage.setItem(DELETED_STATIC_KEY, JSON.stringify([...deletedIds, model.id]));
        }
      }

      setModels((prev) => prev.filter((item) => item.id !== model.id));
    } catch (err) {
      console.error('Error deleting model:', err);
      alert(err instanceof Error ? err.message : 'An error occurred while deleting the model.');
    }
  };

  const filteredAndSortedModels = models
    .filter((item) => {
      const query = searchQuery.toLowerCase();
      return (
        item.title.toLowerCase().includes(query) ||
        item.tags.some((tag) => tag.toLowerCase().includes(query))
      );
    })
    .sort((a, b) => {
      if (sortBy === 'name-asc') {
        return a.title.localeCompare(b.title);
      }
      if (sortBy === 'name-desc') {
        return b.title.localeCompare(a.title);
      }
      return 0;
    });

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
          <label htmlFor="gallery-search">SEARCH COLLECTION</label>
          <div className="input-wrapper">
            <input
              id="gallery-search"
              type="search"
              placeholder="Search by title, type, or period"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>
        </div>

        <div className="sort-box">
          <label htmlFor="gallery-sort">SORT BY</label>
          <select
            id="gallery-sort"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortOption)}
          >
            <option value="newest">Newest added</option>
            <option value="name-asc">Name (A-Z)</option>
            <option value="name-desc">Name (Z-A)</option>
          </select>
        </div>
      </section>

      <div className="grid-header">
        <span className="item-count">
          {isLoading ? 'Loading...' : `${filteredAndSortedModels.length} objects`}
        </span>
        <span className="view-mode">Interactive 3D records</span>
      </div>

      <section className="items-grid">
        {filteredAndSortedModels.map((item) => (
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
                {user && (
                  <button
                    type="button"
                    className="delete-model-btn"
                    title="Delete model"
                    onClick={(e) => handleDelete(e, item)}
                  >
                    Delete
                  </button>
                )}
              </div>

            </div>
          </Link>
        ))}
      </section>
    </>
  );
}
