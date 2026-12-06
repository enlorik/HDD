import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getStatementPdfUrl } from '../data/neercStatementPdfs';
import './Gym.css';

function formatMemory(bytes) {
  if (!bytes) return null;
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

function GymCard({ problem }) {
  return (
    <Link to={`/gym/${problem.id}`} className="gym-card">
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

// Groups problems by contest, preserving first-seen order (problems already
// arrive sorted by id, which sorts by year then letter) - keeps every
// contest's problems and its one statement-PDF booklet together.
function groupByContest(problems) {
  const groups = [];
  const byName = new Map();
  for (const problem of problems) {
    let group = byName.get(problem.contestName);
    if (!group) {
      group = {
        contestName: problem.contestName,
        statementPdfUrl: getStatementPdfUrl(problem.id),
        problems: [],
      };
      byName.set(problem.contestName, group);
      groups.push(group);
    }
    group.problems.push(problem);
  }
  return groups;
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
            Each contest's official problem-statement booklet is linked
            below its problems.
          </p>
        </div>

        {status === 'loading' && <p className="gym-status">Loading problems…</p>}
        {status === 'error' && <p className="gym-status gym-status--error">{error}</p>}

        {status === 'ok' && problems.length === 0 && (
          <p className="gym-status">No gym problems available yet.</p>
        )}

        {status === 'ok' && problems.length > 0 && groupByContest(problems).map((group) => (
          <section key={group.contestName} className="gym-contest-group">
            <div className="gym-contest-group-header">
              <h2 className="gym-contest-group-title">{group.contestName}</h2>
              {group.statementPdfUrl && (
                <a
                  href={group.statementPdfUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="gym-contest-group-pdf-link"
                >
                  Problem statements (PDF) ↗
                </a>
              )}
            </div>
            <div className="gym-grid">
              {group.problems.map((p) => <GymCard key={p.id} problem={p} />)}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

export default Gym;
