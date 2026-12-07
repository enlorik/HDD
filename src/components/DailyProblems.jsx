import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { fetchAllDailyProblems } from '../services/codeforcesService';
import './DailyProblems.css';

const STORAGE_KEY = 'hdd-user-profile';

function loadHandle() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved ? (JSON.parse(saved).codeforcesHandle || '') : '';
  } catch {
    return '';
  }
}

function formatDate(date) {
  return date.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
}

function ratingBadgeClass(rating) {
  if (!rating) return '';
  if (rating <= 1200) return 'daily-rating-badge--green';
  if (rating <= 1600) return 'daily-rating-badge--blue';
  if (rating <= 2000) return 'daily-rating-badge--orange';
  return 'daily-rating-badge--red';
}

function ProblemRow({ displayName, problem, error }) {
  if (error) {
    return (
      <div className="daily-row daily-row--error">
        <span className="daily-row-tag">{displayName}</span>
        <span className="daily-row-error-msg" role="alert">⚠ Failed to load</span>
      </div>
    );
  }

  if (!problem) {
    return (
      <div className="daily-row daily-row--empty">
        <span className="daily-row-tag">{displayName}</span>
        <span className="daily-row-empty-msg">No eligible problems</span>
      </div>
    );
  }

  const cfUrl = `https://codeforces.com/problemset/problem/${problem.contestId}/${problem.index}`;

  return (
    <div className="daily-row">
      <span className="daily-row-tag">{displayName}</span>
      <span className="daily-row-title" title={problem.name}>{problem.name}</span>
      {problem.rating && (
        <span className={`daily-rating-badge ${ratingBadgeClass(problem.rating)}`}>
          {problem.rating}
        </span>
      )}
      <a
        href={cfUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="daily-row-link"
        aria-label={`Open ${problem.name} on Codeforces`}
        title="Open on Codeforces"
      >
        ↗
      </a>
    </div>
  );
}

function DailyProblems() {
  const [handle] = useState(loadHandle);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const results = await fetchAllDailyProblems(handle || null);
      setItems(results);
    } catch (err) {
      console.error('[DailyProblems] Load failed:', err);
      setError('Failed to load problems — please try refreshing.');
    } finally {
      setLoading(false);
    }
  }, [handle]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div className="daily-container">
      <div className="daily-content">
        <div className="daily-header">
          <div className="daily-header-text">
            <h1 className="daily-title">
              Daily Problems <span className="daily-date">— {formatDate(new Date())}</span>
            </h1>
            {!handle && (
              <p className="daily-notice">
                Set your Codeforces handle in{' '}
                <Link to="/profile">Profile</Link>{' '}
                for personalised problems.
              </p>
            )}
          </div>
          <button
            className="daily-refresh-btn"
            onClick={load}
            disabled={loading}
          >
            🔄 Refresh
          </button>
        </div>

        {loading ? (
          <div className="daily-loading">Loading daily problems…</div>
        ) : error ? (
          <div className="daily-error-banner" role="alert">{error}</div>
        ) : (
          <div className="daily-grid">
            {items.map(({ tag, displayName, problem, error: tagError }) => (
              <ProblemRow key={tag} displayName={displayName} problem={problem} error={tagError} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default DailyProblems;
