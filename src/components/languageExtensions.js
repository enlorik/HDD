import { syntaxHighlighting } from '@codemirror/language';
import { cpp } from '@codemirror/lang-cpp';
import { java } from '@codemirror/lang-java';
import { python } from '@codemirror/lang-python';
import {
  ikEditorTheme, ikHighlightStyle, kotlinLanguage,
} from './kotlinCodeMirrorTheme';

// Python/Java/C++ all have real, official CodeMirror 6 language packages
// (unlike Kotlin, which needed the @codemirror/legacy-modes workaround in
// kotlinCodeMirrorTheme.js because no official CM6 Kotlin grammar exists) -
// confirmed directly by inspecting each package's exports before depending
// on them: python()/cpp()/java() are all callable LanguageSupport factories,
// the standard CM6 convention.
const LANGUAGE_MODES = {
  kotlin: kotlinLanguage,
  java: java(),
  python: python(),
  cpp: cpp(),
};

export const SUPPORTED_LANGUAGES = ['kotlin', 'java', 'python', 'cpp'];

export const LANGUAGE_LABELS = {
  kotlin: 'Kotlin',
  java: 'Java',
  python: 'Python',
  cpp: 'C++',
};

export const DEFAULT_STARTERS = {
  kotlin: `fun main() {\n    // solve here\n}\n`,
  java: `import java.util.Scanner;\n\npublic class Main {\n    public static void main(String[] args) {\n        Scanner sc = new Scanner(System.in);\n        // solve here\n    }\n}\n`,
  python: `# solve here\n`,
  cpp: `#include <bits/stdc++.h>\nusing namespace std;\n\nint main() {\n    // solve here\n    return 0;\n}\n`,
};

/**
 * Same shared theme/highlight style across every language - built once
 * from HDD's own --ik-* design tokens in kotlinCodeMirrorTheme.js, so
 * swapping languages never changes how the editor looks, only how it
 * parses.
 */
export function getLanguageExtensions(language) {
  const mode = LANGUAGE_MODES[language] ?? LANGUAGE_MODES.kotlin;
  return [mode, ikEditorTheme, syntaxHighlighting(ikHighlightStyle)];
}
