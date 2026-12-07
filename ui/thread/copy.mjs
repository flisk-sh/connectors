// What the thread kit copies from flisk-sh/code, and how to read each piece out of a file. Used by ui-copy.mjs.

// thread.js is made of these declarations, each from the named code file.
export const DECLARATIONS = {
  'app/web/model.js': ['PREVIEW_MAX', 'ROLE_LABEL', 'truncate', 'plural', 'SESSION_NOTICE', 'toolItem', 'transcriptRows', 'LINE_VERB', 'toolLineView', 'stripAnsi', 'toolCalls', 'pasteable', 'duration', 'stepGroups', 'turns'],
  'app/astryx/App.tsx': ['threadRows'],
};

// Whole files. The only allowed difference is where model.js is imported from.
export const FILES = { 'Steps.tsx': ['app/astryx/Steps.tsx', '../web/model.js'], 'step-groups.js': ['app/web/step-groups.js', './model.js'] };

export const asKit = (text, from) => text.replaceAll(`'${from}'`, "'./thread.js'");

// One top-level declaration without its `export`, or null. A one-line const ends on its line, the rest at the first "}" in column 0.
export function declaration(source, name) {
  const lines = source.split('\n');
  const start = lines.findIndex((l) => new RegExp(`^(export )?(function|const) ${name}\\b`).test(l));
  if (start < 0) return null;
  const end = /[{[(]$/.test(lines[start]) ? lines.findIndex((l, i) => i > start && /^[}\])]/.test(l)) : start;
  return lines.slice(start, end + 1).join('\n').replace(/^export /, '');
}

const KIT_CLASS = /\.fl-(line|pos|neg|term|termblock|step|turn|nest|agents|dots|working|todo|user-bubble|assistant-text)(?![a-z])|\.fl-(line|term)-/;

export const PICKER_CLASS = /\.fl-(mp|mark|skills?)(?![a-z])/;

// The CSS rules that style the kit's classes, one line each. A class that only appears inside :not() does not count.
export const threadRules = (css, classes = KIT_CLASS) =>
  [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selector]) => classes.test(selector.replace(/:not\([^()]*\)/g, '')))
    .map(([, selector, body]) => `${selector.trim().replace(/\s+/g, ' ')} { ${body.trim().replace(/\s+/g, ' ')} }`);
