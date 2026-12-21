import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import CodeMirror from '@uiw/react-codemirror';
import { fetchProblemStatement } from '../services/cfStatement';
import {
  getDraftStorageKey,
  parseProblemWorkspaceQuery,
} from '../utils/problemWorkspace';
import { renderMathInHtml, textToHtml } from '../utils/renderMath';
import {
  DEFAULT_STARTERS, LANGUAGE_LABELS, SUPPORTED_LANGUAGES, getLanguageExtensions,
} from './languageExtensions';
import './ProblemWorkspace.css';

// Kotlin gets its own starter here (not the generic one from
// languageExtensions.js) because it showcases the hdd.algos convenience
// import that kotlinLibrary.js/expandKotlinLibrary() supports - a
// Kotlin-only feature with no equivalent for the other languages, so it's
// deliberately not part of the shared DEFAULT_STARTERS.
const KOTLIN_STARTER_WITH_LIBRARY_IMPORT = `import hdd.algos.*

fun main() {
    // solve here
}`;

function starterFor(language) {
  return language === 'kotlin' ? KOTLIN_STARTER_WITH_LIBRARY_IMPORT : DEFAULT_STARTERS[language];
}

function loadDraft(storageKey, language) {
  try {
    const saved = localStorage.getItem(storageKey);
    return saved === null ? starterFor(language) : saved;
  } catch {
    return starterFor(language);
  }
}

function languageStorageKey(contestId, index) {
  return `hdd-codeforces-lang-${contestId}-${index}`;
}

function loadLanguage(contestId, index) {
  try {
    const saved = localStorage.getItem(languageStorageKey(contestId, index));
    return SUPPORTED_LANGUAGES.includes(saved) ? saved : 'kotlin';
  } catch {
    return 'kotlin';
  }
}

function StatementHtml({ html, fallback }) {
  const renderedHtml = renderMathInHtml(html || textToHtml(fallback));

  return (
    <div
      className="problem-workspace-stmt-text"
      dangerouslySetInnerHTML={{ __html: renderedHtml }}
    />
  );
}

// Headline wording for the Test Result verdict banner - Title Case to match
// how LeetCode's own verdict headline reads ("Wrong Answer", not "Does not
// match sample").
const VERDICT_HEADLINE = {
  mismatch: 'Wrong Answer',
  runtime_error: 'Runtime Error',
  time_limit: 'Time Limit Exceeded',
  internal_error: 'Internal Error',
};

function TestcasePanel({ samples, selectedCase, onSelectCase }) {
  if (!samples?.length) {
    return <p className="problem-workspace-run-placeholder">No samples available for this problem.</p>;
  }

  const active = Math.min(selectedCase, samples.length - 1);

  return (
    <div className="problem-workspace-testcase">
      <div className="problem-workspace-case-pills">
        {samples.map((_, i) => (
          <button
            key={i}
            type="button"
            className={`problem-workspace-case-pill${i === active ? ' problem-workspace-case-pill--active' : ''}`}
            onClick={() => onSelectCase(i)}
          >
            Case {i + 1}
          </button>
        ))}
      </div>
      <div className="problem-workspace-result-label">Input</div>
      <pre className="problem-workspace-result-pre">{samples[active].input}</pre>
      <div className="problem-workspace-result-label">Expected Output</div>
      <pre className="problem-workspace-result-pre">{samples[active].output}</pre>
    </div>
  );
}

function TestResultPanel({ runStatus, runResults, runError, hasSamples, selectedCase, onSelectCase }) {
  if (!hasSamples) {
    return <p className="problem-workspace-run-placeholder">No samples available for this problem.</p>;
  }

  if (runStatus === 'idle') {
    return <p className="problem-workspace-run-placeholder">Run the sample tests to see results here.</p>;
  }

  if (runStatus === 'running') {
    return <p className="problem-workspace-run-placeholder">Running samples…</p>;
  }

  if (runStatus === 'error') {
    return <p className="problem-workspace-run-error">{runError}</p>;
  }

  if (!runResults?.length) {
    return <p className="problem-workspace-run-placeholder">No results returned.</p>;
  }

  // If every result has a compilation error, the per-case breakdown below
  // doesn't apply - nothing ran at all, so show one shared verdict instead.
  const allCompileError = runResults.every(r => r.status === 'compilation_error');
  if (allCompileError) {
    return (
      <div className="problem-workspace-verdict problem-workspace-verdict--fail">
        <div className="problem-workspace-verdict-headline">Compilation Error</div>
        <pre className="problem-workspace-result-pre problem-workspace-result-pre--err">
          {runResults[0].compileOutput}
        </pre>
      </div>
    );
  }

  const passedCount = runResults.filter(r => r.matches).length;
  const allPassed = passedCount === runResults.length;
  const active = Math.min(selectedCase, runResults.length - 1);
  const r = runResults[active];
  const firstFailed = runResults.find(x => !x.matches);

  return (
    <div className="problem-workspace-testresult">
      <div className={`problem-workspace-verdict ${allPassed ? 'problem-workspace-verdict--ok' : 'problem-workspace-verdict--fail'}`}>
        <div className="problem-workspace-verdict-headline">
          {allPassed ? 'Accepted' : (VERDICT_HEADLINE[firstFailed?.status] ?? 'Wrong Answer')}
        </div>
        <div className="problem-workspace-verdict-sub">{passedCount} / {runResults.length} testcases passed</div>
      </div>

      <div className="problem-workspace-case-pills">
        {runResults.map((res, i) => (
          <button
            key={i}
            type="button"
            className={
              `problem-workspace-case-pill problem-workspace-case-pill--${res.matches ? 'ok' : 'fail'}` +
              (i === active ? ' problem-workspace-case-pill--active' : '')
            }
            onClick={() => onSelectCase(i)}
          >
            Case {i + 1}
          </button>
        ))}
      </div>

      <div className="problem-workspace-result-cols">
        <div className="problem-workspace-result-col">
          <div className="problem-workspace-result-label">Expected</div>
          <pre className="problem-workspace-result-pre">{r.expected}</pre>
        </div>
        <div className="problem-workspace-result-col">
          <div className="problem-workspace-result-label">Output</div>
          <pre className="problem-workspace-result-pre">{r.stdout ?? '(no output)'}</pre>
        </div>
      </div>

      {r.compileOutput && (
        <>
          <div className="problem-workspace-result-label">Compiler output</div>
          <pre className="problem-workspace-result-pre problem-workspace-result-pre--err">{r.compileOutput}</pre>
        </>
      )}
      {r.stderr && (
        <>
          <div className="problem-workspace-result-label">Stderr</div>
          <pre className="problem-workspace-result-pre problem-workspace-result-pre--err">{r.stderr}</pre>
        </>
      )}
      {(r.time != null || r.memory != null) && (
        <div className="problem-workspace-result-stats">
          {r.time != null && <span className="problem-workspace-result-meta">{r.time}s</span>}
          {r.memory != null && <span className="problem-workspace-result-meta">{Math.round(r.memory / 1024)} MB</span>}
        </div>
      )}
    </div>
  );
}

function ProblemWorkspace() {
  const { contestId = '', index = '' } = useParams();
  return (
    <ProblemWorkspaceEditor
      key={`${contestId}:${index}`}
      contestId={contestId}
      index={index}
    />
  );
}

function ProblemWorkspaceEditor({ contestId, index }) {
  const location = useLocation();

  const problemDetails = useMemo(() => {
    const stateProblem = location.state?.problem ?? {};
    const queryProblem = parseProblemWorkspaceQuery(location.search);

    return {
      name: stateProblem.name || queryProblem.name,
      rating: stateProblem.rating ?? queryProblem.rating,
      tags: stateProblem.tags?.length ? stateProblem.tags : queryProblem.tags,
    };
  }, [location.search, location.state]);

  const [language, setLanguage] = useState(() => loadLanguage(contestId, index));

  const storageKey = useMemo(
    () => getDraftStorageKey(contestId, index, language),
    [contestId, index, language],
  );

  const [code, setCode] = useState(() => loadDraft(storageKey, language));
  const [hasEdited, setHasEdited] = useState(false);
  const [cursorPos, setCursorPos] = useState({ line: 1, col: 1 });
  // Percentage-of-viewport default (clamped, like LeetCode holds a
  // proportion rather than a fixed pixel width) instead of a flat 320px -
  // the drag handler below still clamps further edits to 220-800px.
  const [leftWidth, setLeftWidth] = useState(() =>
    Math.round(Math.min(800, Math.max(220, window.innerWidth * 0.42))));
  const containerRef = useRef(null);
  const runAbortRef = useRef(null);

  // Statement fetch state
  const [stmtStatus, setStmtStatus] = useState('idle'); // 'idle' | 'loading' | 'ok' | 'error'
  const [statement, setStatement] = useState(null);
  const [stmtError, setStmtError] = useState('');

  // Run samples state
  const [runStatus, setRunStatus] = useState('idle'); // 'idle' | 'running' | 'done' | 'error'
  const [runResults, setRunResults] = useState(null);
  const [runError, setRunError] = useState('');
  // Console tabs (Testcase / Test Result) and which sample's detail is
  // shown, mirroring LeetCode's console structure instead of one flat
  // "always show every sample stacked" list.
  const [resultsTab, setResultsTab] = useState('testcase'); // 'testcase' | 'result'
  const [selectedCase, setSelectedCase] = useState(0);

  useEffect(() => () => { runAbortRef.current?.abort(); }, []);

  useEffect(() => {
    if (!contestId || !index) return;
    let cancelled = false;

    async function loadStatement() {
      setStmtStatus('loading');
      setStatement(null);
      setStmtError('');
      try {
        const data = await fetchProblemStatement(contestId, index);
        if (!cancelled) {
          setStatement(data);
          setStmtStatus('ok');
        }
      } catch (err) {
        if (!cancelled) {
          setStmtError(err.message || 'Failed to load statement.');
          setStmtStatus('error');
        }
      }
    }

    loadStatement();
    return () => { cancelled = true; };
  }, [contestId, index]);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, code);
    } catch (error) {
      console.error('Failed to save Codeforces draft:', error);
    }
  }, [code, storageKey]);

  useEffect(() => {
    if (!contestId || !index) return;
    try {
      localStorage.setItem(languageStorageKey(contestId, index), language);
    } catch (error) {
      console.error('Failed to save selected language:', error);
    }
  }, [contestId, index, language]);

  const handleEditorChange = useCallback((value) => {
    setCode(value);
    setHasEdited(true);
  }, []);

  // Only call setCursorPos when the position actually changed. Without this
  // guard, every dispatch (including the no-op reconfigure effect below)
  // calls setCursorPos with a brand-new object every time, and since
  // useState compares by reference, React treats that as a real change and
  // re-renders - which recreates the editorBasicSetup object below, which
  // (per @uiw/react-codemirror's own reconfigure effect, keyed on that
  // object's identity) re-dispatches, calling this handler again. Confirmed
  // empirically before fixing: a single keystroke produced 4x the DOM
  // updates it should have, via a MutationObserver on the status bar.
  const handleEditorUpdate = useCallback((viewUpdate) => {
    const { state } = viewUpdate.view;
    const line = state.doc.lineAt(state.selection.main.head);
    const nextLine = line.number;
    const nextCol = state.selection.main.head - line.from + 1;
    setCursorPos(prev =>
      (prev.line === nextLine && prev.col === nextCol) ? prev : { line: nextLine, col: nextCol }
    );
  }, []);

  // Memoized so its reference stays stable across renders - passing a fresh
  // object literal here every render was the other half of the loop above.
  const editorBasicSetup = useMemo(() => ({
    tabSize: 4,
    highlightActiveLine: true,
    foldGutter: true,
  }), []);

  const editorExtensions = useMemo(() => getLanguageExtensions(language), [language]);

  const canRunSamples =
    stmtStatus === 'ok' &&
    statement?.samples?.length > 0 &&
    runStatus !== 'running';

  const handleRunSamples = async () => {
    if (!canRunSamples) return;
    const controller = new AbortController();
    runAbortRef.current = controller;
    setRunStatus('running');
    setRunResults(null);
    setRunError('');
    setSelectedCase(0);
    setResultsTab('result');
    try {
      const res = await fetch('/api/run/samples', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          language,
          samples: statement.samples,
          timeLimit: statement.timeLimit,
          memoryLimit: statement.memoryLimit,
        }),
        signal: controller.signal,
      });
      const data = await res.json().catch(() => ({}));
      if (controller.signal.aborted) return;
      if (!res.ok) {
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      setRunResults(data.results);
      setRunStatus('done');
    } catch (err) {
      if (controller.signal.aborted || err.name === 'AbortError') return;
      setRunError(err.message || 'Failed to run samples.');
      setRunStatus('error');
    }
  };

  const handleResetDraft = () => {
    const shouldReset = window.confirm(
      `Reset this local draft to the ${LANGUAGE_LABELS[language]} starter code?`,
    );

    if (!shouldReset) {
      return;
    }

    setCode(starterFor(language));
    setHasEdited(true);
  };

  const handleLanguageChange = (nextLanguage) => {
    if (nextLanguage === language) return;
    runAbortRef.current?.abort();
    setRunStatus('idle');
    setRunResults(null);
    setRunError('');
    setResultsTab('testcase');
    setSelectedCase(0);
    setCode(loadDraft(getDraftStorageKey(contestId, index, nextLanguage), nextLanguage));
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

  const problemLink = `https://codeforces.com/problemset/problem/${contestId}/${index}`;

  const displayTitle =
    statement?.title || problemDetails.name || `${contestId} ${index}`;

  return (
    <div className="problem-workspace-page">
      <div
        ref={containerRef}
        className="problem-workspace-layout"
        style={{ '--left-pane-width': `${leftWidth}px` }}
      >
        {/* ---------------------------------------------------------------- */}
        {/* Left column: problem statement                                    */}
        {/* ---------------------------------------------------------------- */}
        <aside className="problem-workspace-panel problem-workspace-panel--statement">
          <div className="problem-workspace-stmt-tabs" role="tablist" aria-label="Problem panel">
            <span className="problem-workspace-stmt-tab problem-workspace-stmt-tab--active" role="tab" aria-selected="true">
              Description
            </span>
            <span
              className="problem-workspace-stmt-tab problem-workspace-stmt-tab--disabled"
              role="tab"
              aria-disabled="true"
              title="Not available for Codeforces problems"
            >
              Solutions
            </span>
            <span
              className="problem-workspace-stmt-tab problem-workspace-stmt-tab--disabled"
              role="tab"
              aria-disabled="true"
              title="Not available for Codeforces problems"
            >
              Submissions
            </span>
          </div>

          {stmtStatus === 'loading' && (
            <p className="problem-workspace-stmt-loading">Loading statement…</p>
          )}

          {stmtStatus === 'error' && (
            <div className="problem-workspace-stmt-error">
              <p>Could not load the problem statement.</p>
              <p className="problem-workspace-stmt-error-detail">{stmtError}</p>
              <a
                href={problemLink}
                target="_blank"
                rel="noopener noreferrer"
                className="problem-workspace-link"
              >
                Open on Codeforces ↗
              </a>
            </div>
          )}

          {(stmtStatus === 'idle' || stmtStatus === 'ok') && (
            <>
              <h1 className="problem-workspace-title">{displayTitle}</h1>

              <div className="problem-workspace-problem-id">
                {contestId} {index}
              </div>

              {(problemDetails.rating != null || problemDetails.tags?.length > 0) && (
                <div className="problem-workspace-meta">
                  {problemDetails.rating != null && (
                    <span className="problem-workspace-badge">
                      Rating {problemDetails.rating}
                    </span>
                  )}
                  {problemDetails.tags?.map(tag => (
                    <span key={tag} className="problem-workspace-tag">
                      {tag}
                    </span>
                  ))}
                </div>
              )}

              {(statement?.timeLimit || statement?.memoryLimit) && (
                <div className="problem-workspace-limits">
                  {statement.timeLimit && (
                    <span className="problem-workspace-limit-item">
                      ⏱ {statement.timeLimit}
                    </span>
                  )}
                  {statement.memoryLimit && (
                    <span className="problem-workspace-limit-item">
                      🗄 {statement.memoryLimit}
                    </span>
                  )}
                </div>
              )}

              {statement && (
                <div className="problem-workspace-stmt-body">
                  {statement.statement && (
                    <div className="problem-workspace-stmt-section">
                      <StatementHtml
                        html={statement.statementHtml}
                        fallback={statement.statement}
                      />
                    </div>
                  )}

                  {statement.inputSpecification && (
                    <div className="problem-workspace-stmt-section">
                      <h3 className="problem-workspace-stmt-heading">Input</h3>
                      <StatementHtml
                        html={statement.inputSpecificationHtml}
                        fallback={statement.inputSpecification}
                      />
                    </div>
                  )}

                  {statement.outputSpecification && (
                    <div className="problem-workspace-stmt-section">
                      <h3 className="problem-workspace-stmt-heading">Output</h3>
                      <StatementHtml
                        html={statement.outputSpecificationHtml}
                        fallback={statement.outputSpecification}
                      />
                    </div>
                  )}

                  {statement.samples?.length > 0 && statement.samples.map((sample, i) => (
                    <div key={i} className="problem-workspace-example">
                      <div className="problem-workspace-example-title">Example {i + 1}:</div>
                      <div className="problem-workspace-example-box">
                        <div className="problem-workspace-example-row">
                          <span className="problem-workspace-example-key">Input:</span>
                          <pre className="problem-workspace-example-value">{sample.input}</pre>
                        </div>
                        <div className="problem-workspace-example-row">
                          <span className="problem-workspace-example-key">Output:</span>
                          <pre className="problem-workspace-example-value">{sample.output}</pre>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <a
                href={problemLink}
                target="_blank"
                rel="noopener noreferrer"
                className="problem-workspace-link problem-workspace-link--secondary"
              >
                Open original Codeforces page ↗
              </a>
            </>
          )}
        </aside>

        <div
          className="problem-workspace-divider"
          onMouseDown={handleDividerMouseDown}
          role="separator"
          aria-label="Resize panels"
        />

        {/* ---------------------------------------------------------------- */}
        {/* Right column: editor + results                                    */}
        {/* ---------------------------------------------------------------- */}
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
                  className={canRunSamples ? 'problem-workspace-run-btn' : 'problem-workspace-placeholder-btn'}
                  disabled={!canRunSamples}
                  onClick={handleRunSamples}
                  title="Send this draft and the sample inputs to the isolated judge"
                >
                  {runStatus === 'running' ? 'Running…' : '▶ Run Samples'}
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
              placeholder={starterFor(language)}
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
            <div className="problem-workspace-results-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={resultsTab === 'testcase'}
                className={
                  resultsTab === 'testcase'
                    ? 'problem-workspace-results-tab problem-workspace-results-tab--active'
                    : 'problem-workspace-results-tab'
                }
                onClick={() => setResultsTab('testcase')}
              >
                Testcase
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={resultsTab === 'result'}
                className={
                  resultsTab === 'result'
                    ? 'problem-workspace-results-tab problem-workspace-results-tab--active'
                    : 'problem-workspace-results-tab'
                }
                onClick={() => setResultsTab('result')}
              >
                Test Result
              </button>
            </div>
            {resultsTab === 'testcase' ? (
              <TestcasePanel
                samples={statement?.samples}
                selectedCase={selectedCase}
                onSelectCase={setSelectedCase}
              />
            ) : (
              <TestResultPanel
                runStatus={runStatus}
                runResults={runResults}
                runError={runError}
                hasSamples={statement?.samples?.length > 0}
                selectedCase={selectedCase}
                onSelectCase={setSelectedCase}
              />
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

export default ProblemWorkspace;
