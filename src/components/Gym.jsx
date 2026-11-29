import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import './Gym.css';

function formatMemory(bytes) {
  if (!bytes) return null;
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

function GymCard({ problem }) {
  return (
    <Link to={`/gym/${problem.id}`} className="gym-card">
      <div className="gym-card-contest">{problem.contestName}</div>
      <div className="gym-card-title">
        <span className="gym-card-letter">{problem.letter}</span>
        {problem.title}
      </div>
      <div className="gym-card-meta">
        <span>{problem.testCount} real tests</span>
        {problem.timeLimitSeconds && <span>{problem.timeLimitSeconds}s</span>}
        {formatMemory(problem.memoryLimitBytes) && <span>{formatMemory(problem.memoryLimitBytes)}</span>}
      </div>
    </Link>
  );
}

function Gym() {
  const [status, setStatus] = useState('loading'); // 'loading' | 'ok' | 'error'
  const [problems, setProblems] = useState([]);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const res = await fetch('/api/gym/problems');
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        if (!cancelled) {
          setProblems(data.problems || []);
          setStatus('ok');
        }
      } catch (err) {
        if (!cancelled) {
          setError(err.message || 'Failed to load gym problems.');
          setStatus('error');
        }
      }
    }
    load();
    return () => { cancelled = true; };
  }, []);

  return (
    <div className="gym-container">
      <div className="gym-content">
        <div className="gym-header">
          <h1 className="gym-title">Gym</h1>
          <p className="gym-subtitle">
            Real ICPC regional problems, checked against the actual full test
            data published by the contest organizers — not just public
            samples.
          </p>
          <p className="gym-attribution">
            Test data sourced from each contest's official training archive.
            Problem statements are not reproduced here — every card links to
            the original problem on Codeforces Gym.
          </p>
        </div>

        {status === 'loading' && <p className="gym-status">Loading problems…</p>}
        {status === 'error' && <p className="gym-status gym-status--error">{error}</p>}

        {status === 'ok' && problems.length === 0 && (
          <p className="gym-status">No gym problems available yet.</p>
        )}

        {status === 'ok' && problems.length > 0 && (
          <div className="gym-grid">
            {problems.map((p) => <GymCard key={p.id} problem={p} />)}
          </div>
        )}
      </div>
    </div>
  );
}

export default Gym;
