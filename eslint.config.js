// Lint rules for all JavaScript here, run by tools/lint.sh from the pre-commit hook and CI.
// Each runtime (page, Node, preload) gets its own globals so a typo cannot pass as a global.

'use strict';

const js = require('@eslint/js');

/** Names the browser gives a page, plus what our own pages put on window. */
const BROWSER = {
  window: 'readonly', document: 'readonly', navigator: 'readonly',
  console: 'readonly', getComputedStyle: 'readonly', requestAnimationFrame: 'readonly',
  setTimeout: 'readonly', clearTimeout: 'readonly',
  setInterval: 'readonly', clearInterval: 'readonly',
  Node: 'readonly', Element: 'readonly', CSS: 'readonly',
  performance: 'readonly', fetch: 'readonly', URL: 'readonly',
};

/** Node's own globals, for the main process, the tools and the tests. */
const NODE = {
  require: 'readonly', module: 'writable', exports: 'writable',
  __dirname: 'readonly', __filename: 'readonly',
  process: 'readonly', console: 'readonly', Buffer: 'readonly',
  setTimeout: 'readonly', clearTimeout: 'readonly',
  setInterval: 'readonly', clearInterval: 'readonly', setImmediate: 'readonly',
  URL: 'readonly', TextDecoder: 'readonly', TextEncoder: 'readonly',
  structuredClone: 'readonly', fetch: 'readonly', AbortController: 'readonly',
  AbortSignal: 'readonly',
  WebSocket: 'readonly',
  // Used by protocol.handle in Electron's main process.
  Response: 'readonly', Request: 'readonly', Headers: 'readonly', Blob: 'readonly',
};

const LAYOUT = {
  // Continuation lines may align with the first argument.
  indent: ['error', 2, {
    SwitchCase: 1,
    CallExpression: { arguments: 'first' },
    FunctionDeclaration: { parameters: 'first' },
    FunctionExpression: { parameters: 'first' },
    ArrayExpression: 'first',
    ObjectExpression: 'first',
    ImportDeclaration: 'first',
    flatTernaryExpressions: true,
    ignoredNodes: ['TemplateLiteral *', 'ConditionalExpression'],
  }],
  'max-len': ['error', { code: 96, ignoreUrls: true, ignoreRegExpLiterals: true }],
  'no-trailing-spaces': 'error',
  'eol-last': 'error',
  semi: ['error', 'always'],
  quotes: ['error', 'single', { avoidEscape: true }],
  'comma-dangle': ['error', 'always-multiline'],
  'object-curly-spacing': ['error', 'always'],
  'space-before-blocks': 'error',
  'keyword-spacing': 'error',
  'arrow-spacing': 'error',
  'no-multiple-empty-lines': ['error', { max: 2, maxBOF: 0, maxEOF: 1 }],
};

const CORRECTNESS = {
  'no-unused-vars': ['error', { args: 'after-used', argsIgnorePattern: '^_' }],
  'no-var': 'error',
  'prefer-const': 'error',
  eqeqeq: ['error', 'always', { null: 'ignore' }],
  'no-implicit-coercion': ['error', { boolean: false }],
  'no-return-await': 'error',
  // No require-await: test doubles for async bridges must be async without awaiting.
  'no-shadow': 'error',
  // An empty catch must carry a comment saying why.
  'no-empty': ['error', { allowEmptyCatch: false }],
  // Ideographic spaces are normal in Japanese comments and strings.
  'no-irregular-whitespace': ['error', { skipComments: true, skipStrings: true,
                                         skipTemplates: true }],
};

module.exports = [
  { ignores: ['**/node_modules/**', 'app/vendor/**', 'data/**', 'bin/**'] },

  js.configs.recommended,

  {
    rules: { ...LAYOUT, ...CORRECTNESS },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
  },

  // The main process, the build tools and the tests: Node, CommonJS.
  {
    files: ['app/*.js', 'app/main/**/*.js', 'app/shell/**/*.js', 'tools/**/*.js',
            'test/**/*.js', 'eslint.config.js'],
    languageOptions: { sourceType: 'commonjs', globals: NODE },
  },

  // Preload scripts see both sides — that is what they are for.
  {
    files: ['app/preload/**/*.js'],
    languageOptions: { sourceType: 'commonjs', globals: { ...NODE, ...BROWSER } },
  },

  // Page scripts: classic scripts that share one global scope.
  {
    files: ['app/renderer/**/*.js', 'app/settings/**/*.js', 'app/setup/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      // Cross-file exports go through `window`, so no extra globals are declared.
      globals: BROWSER,
    },
    rules: {
      'no-unused-vars': ['error', { args: 'after-used', argsIgnorePattern: '^_',
                                    varsIgnorePattern: '^(init)$' }],
    },
  },
];
