import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { getStatementPdfUrl } from '../data/neercStatementPdfs';
import './Gym.css';

// All 5 current contest names share the same "(Northeastern European
// Regional Contest)" suffix - redundant in a narrow column header, so
// strip it and keep the full name as a hover title instead.
function shortContestLabel(contestName) {
  return contestName.replace(/\s*\([^)]*\)\s*$/, '');
}

function GymRow({ problem }) {
  return (
    <Link to={`/gym/${problem.id}`} className="gym-row" title={problem.title}>
      <span className="gym-row-letter">{problem.letter}</span>
      <span className="gym-row-title">{problem.title}</span>
      <span className="gym-row-tests">{problem.testCount}</span>
    </Link>
  );
}

function GymColumn({ group }) {
  return (
    <div className="gym-column">
      <div className="gym-column-header">
        <div className="gym-column-heading">
          <h2 className="gym-column-title" title={group.contestName}>
            {shortContestLabel(group.contestName)}
          </h2>
          <span className="gym-column-count">{group.problems.length}</span>
        </div>
        {group.statementPdfUrl && (
          <a
            href={group.statementPdfUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="gym-column-pdf-link"
          >
            Problem set (PDF) ↗
          </a>
        )}
      </div>
      <div
        className="gym-column-rows"
        style={{ gridTemplateRows: `repeat(${group.problems.length}, 1fr)` }}
      >
        {group.problems.map((p) => <GymRow key={p.id} problem={p} />)}
      </div>
    </div>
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

  const groups = groupByContest(problems);

  return (
    <div className="gym-container">
      <div className="gym-content">
        <div className="gym-header">
          <h1 className="gym-title">Gym</h1>
          <p className="gym-subtitle">
            ICPC regional problems from each contest's official archive.
          </p>
        </div>

        {status === 'loading' && <p className="gym-status">Loading problems…</p>}
        {status === 'error' && <p className="gym-status gym-status--error">{error}</p>}

        {status === 'ok' && problems.length === 0 && (
          <p className="gym-status">No gym problems available yet.</p>
        )}

        {status === 'ok' && groups.length > 0 && (
          <div
            className="gym-columns"
            style={{ gridTemplateColumns: `repeat(${groups.length}, 1fr)` }}
          >
            {groups.map((group) => <GymColumn key={group.contestName} group={group} />)}
          </div>
        )}
      </div>
    </div>
  );
}

export default Gym;
