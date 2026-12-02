// Every code block of the README and the docs is type-checked against this SDK. A page shows its imports once, in its first block that has any;
// the other blocks of the page are fragments that use them.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const pages = ['README.md', ...fs.readdirSync(path.join(root, 'docs')).filter((f) => f.endsWith('.md')).map((f) => 'docs/' + f)];
const blocks = (page) => [...fs.readFileSync(path.join(root, page), 'utf8').matchAll(/^```(\w*)\r?\n([\s\S]*?)^```/gm)].map((m) => ({ language: m[1], code: m[2] }));

// The library files are parsed once and shared by all blocks.
const parsed = new Map();
let last;

function errors(name, code, language) {
  const file = path.join(root, `block.${language}`);
  const options = { strict: true, noEmit: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, moduleResolution: ts.ModuleResolutionKind.Node10, types: ['node'], typeRoots: [path.join(root, 'node_modules/@types')],
    lib: ['lib.es2022.d.ts'], esModuleInterop: true, skipLibCheck: true, allowJs: true, checkJs: true, baseUrl: root, paths: { '@metarpc/nodetradelocker': ['src/index.d.ts'] } };
  const host = ts.createCompilerHost(options);
  const { getSourceFile, fileExists, readFile } = host;
  const mine = (f) => path.resolve(f) === file;
  host.getSourceFile = (f, ...rest) => {
    if (mine(f)) return ts.createSourceFile(f, code, ts.ScriptTarget.ES2022, true);
    if (!parsed.has(f)) parsed.set(f, getSourceFile.call(host, f, ...rest));
    return parsed.get(f);
  };
  host.fileExists = (f) => mine(f) || fileExists.call(host, f);
  host.readFile = (f) => (mine(f) ? code : readFile.call(host, f));
  const program = last = ts.createProgram([file], options, host, last);
  const own = program.getSourceFile(file);
  // only the block itself: the SDK and the libraries are compiled by `npm run build`
  return [...program.getOptionsDiagnostics(), ...program.getSyntacticDiagnostics(own), ...program.getSemanticDiagnostics(own)].map((d) => `${name}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')} [${d.file && d.start !== undefined ? code.slice(0, d.start).split('\n').length : '?'}]`);
}

test('every code block names its language and is checked', () => {
  for (const page of pages) for (const b of blocks(page)) assert.ok(['js', 'ts', 'bash'].includes(b.language), `${page}: a block without a known language: ${b.code.slice(0, 60)}`);
});

for (const page of pages) {
  const all = blocks(page);
  if (!all.some((b) => b.language === 'ts' || b.language === 'js')) continue;
  test(`the code of ${page} builds`, () => {
    const first = all.find((b) => b.language === 'ts' && /^import /m.test(b.code));
    const shown = first ? [...first.code.matchAll(/^import .*$/gm)].map((m) => m[0]).join('\n') : '';
    const setup = first ? first.code.replace(/^import .*$/gm, '') : '';
    for (const [i, b] of all.entries()) {
      const name = `${page} block ${i + 1}`;
      if (b.language === 'js') assert.deepEqual(errors(name, b.code, 'js'), []);
      if (b.language !== 'ts') continue;
      if (/^import /m.test(b.code)) {
        const imports = [...b.code.matchAll(/^import .*$/gm)].map((m) => m[0]).join('\n');
        assert.deepEqual(errors(name, `${imports}\nexport async function block() {\n${b.code.replace(/^import .*$/gm, '')}\n}\n`, 'ts'), []);
      } else {
        assert.ok(first, `${name} uses names that the page never imports`);
        assert.deepEqual(errors(name, `${shown}\nexport async function block() {\n${setup}\n{\n${b.code}\n}\n}\n`, 'ts'), []);
      }
    }
  });
}

test('the check itself finds a mistake', () => {
  assert.notDeepEqual(errors('x', "import { TradeLockerAccount } from '@metarpc/nodetradelocker';\nnew TradeLockerAccount().noSuchCall();\n", 'ts'), []);
  assert.notDeepEqual(errors('x', 'notDefined();\n', 'js'), []);
});
