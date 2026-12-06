import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import CodeMirror from '@uiw/react-codemirror';
import {
  DEFAULT_STARTERS, LANGUAGE_LABELS, SUPPORTED_LANGUAGES, getLanguageExtensions,
} from './languageExtensions';
import { getStatementPdfUrl } from '../data/neercStatementPdfs';
import './ProblemWorkspace.css';
import './GymWorkspace.css';

function languageStorageKey(gymId) {
  return `hdd-gym-lang-${gymId}`;
}

function loadLanguage(gymId) {
  try {
    const saved = localStorage.getItem(languageStorageKey(gymId));
    return SUPPORTED_LANGUAGES.includes(saved) ? saved : 'kotlin';
  } catch {
    return 'kotlin';
  }
}

// Draft storage is keyed by language too, so switching languages on the
// same problem keeps each language's own in-progress draft instead of
// overwriting it.
function draftStorageKey(gymId, language) {
  const legacyKey = `hdd-gym-draft-${gymId}`;
  return language === 'kotlin' ? legacyKey : `${legacyKey}-${language}`;
}

function loadDraft(storageKey, language) {
  try {
    const saved = localStorage.getItem(storageKey)
      ?? (language === 'kotlin' ? localStorage.getItem(`${storageKey}-kotlin`) : null);
    return saved === null ? DEFAULT_STARTERS[language] : saved;
  } catch {
    return DEFAULT_STARTERS[language];
  }
}

const FAILURE_LABEL = {
  mismatch: 'Wrong answer',
  runtime_error: 'Runtime error',
  time_limit: 'Time limit exceeded',
};

function GymResult({ runStatus, runResult, runError }) {
  if (runStatus === 'idle') {
    return <p className="gym-run-placeholder">Run against the real test set to see results here.</p>;
  }
  if (runStatus === 'running') {
    return <p className="gym-run-placeholder">Compiling and running against the full test set…</p>;
  }
  if (runStatus === 'error') {
    return <p className="gym-run-error">{runError}</p>;
  }
  if (!runResult) {
    return <p className="gym-run-placeholder">No result returned.</p>;
  }

  if (runResult.status === 'compilation_error' || runResult.status === 'internal_error') {
    return (
      <div className="gym-result-card gym-result-card--fail">
        <div className="gym-result-status">
          {runResult.status === 'internal_error' ? 'Compilation timed out' : 'Compilation error'}
        </div>
        <p className="gym-run-placeholder">Try the sample runner for compiler diagnostics.</p>
      </div>
    );
  }

  const allPassed = runResult.failedTest === null;

  return (
    <div className={`gym-result-card ${allPassed ? 'gym-result-card--ok' : 'gym-result-card--fail'}`}>
      <div className="gym-result-status">
        {allPassed
          ? `Accepted — ${runResult.passedCount} / ${runResult.total} tests passed`
          : `${FAILURE_LABEL[runResult.failedTest.status] ?? runResult.failedTest.status} on test ${runResult.failedTest.index} — ${runResult.passedCount} / ${runResult.total} passed before this`}
      </div>

      {!allPassed && <p className="gym-run-placeholder">Hidden test input and output are not shown.</p>}
    </div>
  );
}

function GymWorkspace() {
  const { gymId } = useParams();
  return <GymWorkspaceEditor key={gymId} gymId={gymId} />;
}

function GymWorkspaceEditor({ gymId }) {
  const [language, setLanguage] = useState(() => loadLanguage(gymId));
  const storageKey = useMemo(() => draftStorageKey(gymId, language), [gymId, language]);
  const [code, setCode] = useState(() => loadDraft(storageKey, language));
  const [hasEdited, setHasEdited] = useState(false);
  const [cursorPos, setCursorPos] = useState({ line: 1, col: 1 });
  const [leftWidth, setLeftWidth] = useState(320);
  const containerRef = useRef(null);
  const runAbortRef = useRef(null);

  const [problemStatus, setProblemStatus] = useState('loading'); // 'loading' | 'ok' | 'error'
  const [problem, setProblem] = useState(null);
  const [problemError, setProblemError] = useState('');

  const [runStatus, setRunStatus] = useState('idle'); // 'idle' | 'running' | 'done' | 'error'
  const [runResult, setRunResult] = useState(null);
  const [runError, setRunError] = useState('');

  useEffect(() => () => { runAbortRef.current?.abort(); }, []);

  useEffect(() => {
    try {
      localStorage.setItem(languageStorageKey(gymId), language);
    } catch (error) {
      console.error('Failed to save selected language:', error);
    }
  }, [gymId, language]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setProblemStatus('loading');
      try {
        const res = await fetch('/api/gym/problems');
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        const found = (data.problems || []).find((p) => p.id === gymId);
        if (cancelled) return;
        if (!found) {
          setProblemError('Unknown gym problem.');
          setProblemStatus('error');
          return;
        }
        setProblem(found);
        setProblemStatus('ok');
      } catch (err) {
        if (!cancelled) {
          setProblemError(err.message || 'Failed to load problem.');
          setProblemStatus('error');
        }
      }
    }
    load();
    return () => { cancelled = true; };
  }, [gymId]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, code);
    } catch (error) {
      console.error('Failed to save gym draft:', error);
    }
  }, [code, storageKey]);

  const handleEditorChange = useCallback((value) => {
    setCode(value);
    setHasEdited(true);
  }, []);

  const handleEditorUpdate = useCallback((viewUpdate) => {
    const { state } = viewUpdate.view;
    const line = state.doc.lineAt(state.selection.main.head);
    const nextLine = line.number;
    const nextCol = state.selection.main.head - line.from + 1;
    setCursorPos(prev =>
      (prev.line === nextLine && prev.col === nextCol) ? prev : { line: nextLine, col: nextCol }
    );
  }, []);

  const editorBasicSetup = useMemo(() => ({
    tabSize: 4,
    highlightActiveLine: true,
    foldGutter: true,
  }), []);

  const editorExtensions = useMemo(() => getLanguageExtensions(language), [language]);
  const statementPdfUrl = useMemo(() => getStatementPdfUrl(gymId), [gymId]);

  const canRun = problemStatus === 'ok' && runStatus !== 'running';

  const handleRun = async () => {
    if (!canRun) return;
    const controller = new AbortController();
    runAbortRef.current = controller;
    setRunStatus('running');
    setRunResult(null);
    setRunError('');
    try {
      const res = await fetch(`/api/run/gym/${gymId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, language }),
        signal: controller.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (controller.signal.aborted) return;
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setRunResult(data);
      setRunStatus('done');
    } catch (err) {
      if (controller.signal.aborted || err.name === 'AbortError') return;
      setRunError(err.message || 'Failed to run against the test set.');
      setRunStatus('error');
    }
  };

  const handleResetDraft = () => {
    const shouldReset = window.confirm(`Reset this local draft to the ${LANGUAGE_LABELS[language]} starter code?`);
    if (!shouldReset) return;
    setCode(DEFAULT_STARTERS[language]);
    setHasEdited(true);
  };

  const handleLanguageChange = (nextLanguage) => {
    if (nextLanguage === language) return;
    runAbortRef.current?.abort();
    setRunStatus('idle');
    setRunResult(null);
    setRunError('');
    setCode(loadDraft(draftStorageKey(gymId, nextLanguage), nextLanguage));
    setHasEdited(false);
    setLanguage(nextLanguage);
  };

  const handleDividerMouseDown = useCallback((e) => {
    e.preventDefault();
    const onMouseMove = (ev) => {
      if (!containerRef.current) return;
      const left = containerRef.current.getBoundingClientRect().left;
      setLeftWidth(Math.min(800, Math.max(220, ev.clientX - left)));
    };
    const onMouseUp = () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }, []);

  return (
    <div className="problem-workspace-page">
      <div
        ref={containerRef}
        className="problem-workspace-layout"
        style={{ '--left-pane-width': `${leftWidth}px` }}
      >
        <aside className="problem-workspace-panel problem-workspace-panel--statement">
          <div className="problem-workspace-section-label">Gym — Real Full Tests</div>

          {problemStatus === 'loading' && <p className="problem-workspace-stmt-loading">Loading…</p>}

          {problemStatus === 'error' && (
            <p className="problem-workspace-stmt-error">{problemError}</p>
          )}

          {problemStatus === 'ok' && problem && (
            <>
              <h1 className="problem-workspace-title">
                {problem.letter}. {problem.title}
              </h1>
              <div className="problem-workspace-problem-id">{problem.contestName}</div>

              <div className="problem-workspace-limits">
                <span className="problem-workspace-limit-item">⏱ {problem.timeLimitSeconds}s</span>
                <span className="problem-workspace-limit-item">
                  🗄 {Math.round(problem.memoryLimitBytes / (1024 * 1024))} MB
                </span>
              </div>

              <div className="problem-workspace-meta">
                <span className="problem-workspace-badge">{problem.testCount} real tests</span>
              </div>

              {statementPdfUrl ? (
                <div className="gym-statement-pdf">
                  <div className="gym-statement-pdf-bar">
                    <span>{problem.contestName} — official problem set</span>
                    <a
                      href={statementPdfUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="problem-workspace-link problem-workspace-link--secondary"
                    >
                      Open in new tab ↗
                    </a>
                  </div>
                  <iframe
                    src={statementPdfUrl}
                    title={`${problem.contestName} problem statements`}
                    className="gym-statement-pdf-frame"
                  />
                  <p className="gym-statement-pdf-hint">
                    This is the whole contest's booklet, not just problem {problem.letter} —
                    scroll or use your PDF viewer's search to jump to it. If the embedded
                    view doesn't render (e.g. on mobile Safari), use "Open in new tab" above,
                    or{' '}
                    <a
                      href={problem.gymUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="problem-workspace-link--secondary"
                    >
                      read it on Codeforces Gym ↗
                    </a>.
                  </p>
                </div>
              ) : (
                <div className="gym-statement-notice">
                  <p>
                    This problem's statement isn't reproduced here — read it on
                    the original Codeforces Gym page, then come back and solve
                    it against the real test data below.
                  </p>
                  <a
                    href={problem.gymUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="problem-workspace-link"
                  >
                    Read the problem statement on Codeforces Gym ↗
                  </a>
                </div>
              )}

              <div className="gym-statement-notice gym-statement-notice--muted">
                <p>
                  Checked against the real full test set published by the
                  contest organizer, not just public samples. Your submission is sent to an isolated judge.
                </p>
              </div>
            </>
          )}
        </aside>

        <div
          className="problem-workspace-divider"
          onMouseDown={handleDividerMouseDown}
          role="separator"
          aria-label="Resize panels"
        />

        <section className="problem-workspace-main">
          <div className="problem-workspace-panel problem-workspace-panel--editor">
            <div className="problem-workspace-header">
              <div className="problem-workspace-editor-tabs" role="tablist" aria-label="Language">
                {SUPPORTED_LANGUAGES.map((lang) => (
                  <button
                    key={lang}
                    type="button"
                    role="tab"
                    aria-selected={lang === language}
                    className={
                      lang === language
                        ? 'problem-workspace-lang-tab problem-workspace-lang-tab--active'
                        : 'problem-workspace-lang-tab'
                    }
                    onClick={() => handleLanguageChange(lang)}
                  >
                    {LANGUAGE_LABELS[lang]}
                  </button>
                ))}
              </div>
              <div className="problem-workspace-actions">
                <button
                  type="button"
                  className={canRun ? 'problem-workspace-run-btn' : 'problem-workspace-placeholder-btn'}
                  disabled={!canRun}
                  onClick={handleRun}
                >
                  {runStatus === 'running' ? 'Running…' : '▶ Run Full Tests'}
                </button>
                <button
                  type="button"
                  className="problem-workspace-reset-btn"
                  onClick={handleResetDraft}
                  title={`Reset this draft to the ${LANGUAGE_LABELS[language]} starter code`}
                >
                  ↺ Reset
                </button>
              </div>
            </div>

            <CodeMirror
              value={code}
              onChange={handleEditorChange}
              onUpdate={handleEditorUpdate}
              theme="none"
              extensions={editorExtensions}
              placeholder={DEFAULT_STARTERS[language]}
              basicSetup={editorBasicSetup}
              className="problem-workspace-editor-cm"
              aria-label={`${LANGUAGE_LABELS[language]} code editor`}
            />

            <div className="problem-workspace-editor-statusbar">
              <span>{hasEdited ? 'Saved' : 'No changes'}</span>
              <span>Ln {cursorPos.line}, Col {cursorPos.col}</span>
            </div>
          </div>

          <div className="problem-workspace-panel problem-workspace-panel--results">
            <div className="problem-workspace-results-tabs">
              <span className="problem-workspace-results-tab problem-workspace-results-tab--active">
                Test Result
              </span>
            </div>
            <GymResult runStatus={runStatus} runResult={runResult} runError={runError} />
          </div>
        </section>
      </div>
    </div>
  );
}

export default GymWorkspace;
