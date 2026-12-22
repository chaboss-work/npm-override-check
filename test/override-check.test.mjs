import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { check, listOverrides, satisfies } from '../override-check.mjs';

function project(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'override-check-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), typeof content === 'string' ? content : JSON.stringify(content));
  }
  return root;
}

test('ranges', () => {
  const cases = [
    ['1.2.3', '^1.2.0', true], ['2.0.0', '^1.2.0', false], ['0.2.5', '^0.2.3', true], ['0.3.0', '^0.2.3', false],
    ['0.0.4', '^0.0.3', false], ['1.2.9', '~1.2.3', true], ['1.3.0', '~1.2.3', false], ['1.9.0', '~1', true],
    ['3.5.2', '3.4.17', false], ['3.4.17', '3.4.17', true], ['3.4.99', '3.4', true], ['3.4.1', '3.x', true],
    ['8.1.12', '>=8.0.2', true], ['7.5.24', '>=8.0.2', false], ['1.5.0', '>=1.0.0 <2.0.0', true],
    ['2.0.0', '>=1.0.0 <2.0.0', false], ['3.0.0', '^1.0.0 || ^3.0.0', true], ['1.5.0', '1.0.0 - 2.0.0', true],
    ['5.0.0', '*', true], ['1.0.0', '<= 1.0.0', true], ['1.0.0-rc.1', '>=1.0.0', false], ['2.1.0', '>2', false], ['3.0.0', '>2', true],
    ['1.0.0', 'github:a/b', null], ['1.0.0', 'latest', null],
  ];
  for (const [version, range, expected] of cases) assert.equal(satisfies(version, range), expected, `${version} in ${range}`);
});

test('all override shapes', () => {
  assert.deepEqual(listOverrides({
    dependencies: { e: '^5.0.0' },
    overrides: { a: '1.0.0', '@s/b@^2': '2.1.0', c: { '.': '3.0.0', d: '4.0.0' }, e: '$e' },
  }), [
    { name: 'a', wanted: '1.0.0', parent: null }, { name: '@s/b', wanted: '2.1.0', parent: null },
    { name: 'c', wanted: '3.0.0', parent: null }, { name: 'd', wanted: '4.0.0', parent: 'c' },
    { name: 'e', wanted: '^5.0.0', parent: null },
  ]);
});

test('finds a copy that the override does not reach', (t) => {
  const root = project(t, {
    'package.json': { overrides: { editor: { dompurify: '^3.5.0' } } },
    'node_modules/editor/package.json': { name: 'editor', version: '1.0.0', dependencies: { dompurify: '3.4.17' } },
    'node_modules/editor/esm/vendor/purify.js': '/*! @license DOMPurify 3.4.17 | (c) Cure53 */\nexport default 1;\n',
    'node_modules/dompurify/package.json': { name: 'dompurify', version: '3.5.2' },
    'node_modules/dompurify/dist/purify.js': '/*! @license DOMPurify 3.5.2 */',
  });
  const [result] = check(root);
  assert.equal(result.problems.length, 1);
  assert.match(result.problems[0], /own copy of dompurify 3\.4\.17 .*node_modules\/editor\/esm\/vendor\/purify\.js/);
});

test('a bundled copy that is already new enough is fine', (t) => {
  const root = project(t, {
    'package.json': { overrides: { dompurify: '^3.5.0' } },
    'node_modules/editor/package.json': { name: 'editor', version: '1.1.0', dependencies: { dompurify: '^3.5.0' } },
    'node_modules/editor/purify.js': '/*! @license DOMPurify 3.5.1 */',
    'node_modules/dompurify/package.json': { name: 'dompurify', version: '3.5.2' },
  });
  const [result] = check(root);
  assert.deepEqual(result.problems, []);
  assert.match(result.notes[0], /can probably remove this rule/);
});

test('warns about a major jump, and about an override that npm did not apply', (t) => {
  const root = project(t, {
    'package.json': { overrides: { tar: '^8.1.2' } },
    'node_modules/gyp/package.json': { name: 'gyp', version: '2.0.3', dependencies: { tar: '^7.4.0' } },
    'node_modules/tar/package.json': { name: 'tar', version: '8.1.12' },
    'node_modules/old/package.json': { name: 'old', version: '1.0.0', dependencies: { tar: '^7.4.0' } },
    'node_modules/old/node_modules/tar/package.json': { name: 'tar', version: '7.5.24' },
  });
  const [result] = check(root);
  assert.equal(result.problems.length, 1);
  assert.match(result.problems[0], /still 7\.5\.24/);
  assert.ok(result.notes.some((n) => /gyp@2\.0\.3 asks for \^7\.4\.0 and gets 8\.1\.12 \(another major version/.test(n)));
});

test('a rule for a package that is not installed', (t) => {
  const [result] = check(project(t, { 'package.json': { overrides: { nothing: '1.0.0' } }, 'node_modules/a/package.json': { name: 'a', version: '1.0.0' } }));
  assert.match(result.notes[0], /not installed/);
});
