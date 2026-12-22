#!/usr/bin/env node
// npm-override-check: did your "overrides" really replace the code, and do you still need them?
//
//   node override-check.mjs [project folder] [--json]
//
// "npm audit" only looks at version numbers in the lockfile. This script looks at the installed files.
// Reads only, changes nothing, needs no packages and no network. MIT license.
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_FILE = 25 * 1024 * 1024;
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

// --- the small part of semver we need ---------------------------------------------------------------
const parse = (text) => {
  const m = /^\s*[v=]*\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?(-[0-9A-Za-z.-]+)?/.exec(text ?? '');
  return m && { n: [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)], parts: m[3] ? 3 : m[2] ? 2 : 1, pre: m[4] ?? '' };
};
const compare = (a, b) => {
  for (let i = 0; i < 3; i++) if (a.n[i] !== b.n[i]) return a.n[i] - b.n[i];
  return a.pre === b.pre ? 0 : !a.pre ? 1 : !b.pre ? -1 : a.pre < b.pre ? -1 : 1;
};
const upTo = (n, index) => ({ n: n.map((v, i) => (i < index ? v : i === index ? v + 1 : 0)), pre: '' });

function comparator(token) {
  const [, op, rest] = /^(\^|~|>=|<=|>|<|=)?\s*(.*)$/.exec(token);
  if (/^[*xX]?$/.test(rest)) return () => true;
  const clean = rest.replace(/\.[*xX].*$/, '');
  const base = parse(clean);
  if (!base) return null;
  const range = (end) => (v) => compare(v, base) >= 0 && compare(v, end) < 0;
  if (op === '^') {
    const first = base.n.findIndex((v) => v > 0);
    return range(upTo(base.n, first === -1 ? base.parts - 1 : Math.min(first, base.parts - 1)));
  }
  if (op === '~') return range(upTo(base.n, Math.min(1, base.parts - 1)));
  if (op === '>=') return (v) => compare(v, base) >= 0;
  if (op === '>') return (v) => (base.parts < 3 ? compare(v, upTo(base.n, base.parts - 1)) >= 0 : compare(v, base) > 0);
  if (op === '<') return (v) => compare(v, base) < 0;
  if (op === '<=') return (v) => (base.parts < 3 ? compare(v, upTo(base.n, base.parts - 1)) < 0 : compare(v, base) <= 0);
  return base.parts < 3 ? range(upTo(base.n, base.parts - 1)) : (v) => compare(v, base) === 0;
}

/** true / false, or null if the range is something else (a git URL, a tag, "$name", ...). */
export function satisfies(version, range) {
  const v = parse(version);
  if (!v || typeof range !== 'string') return null;
  let known = false;
  for (const part of range.split('||')) {
    const spaced = part.trim().replace(/(\S+)\s+-\s+(\S+)/, '>=$1 <=$2').replace(/(\^|~|>=|<=|>|<|=)\s+/g, '$1');
    const tests = spaced.split(/\s+/).map(comparator);
    if (tests.includes(null)) continue;
    known = true;
    if (tests.every((t) => t(v))) return true;
  }
  return known ? false : null;
}

// --- reading the project ----------------------------------------------------------------------------
/** "overrides" as a flat list: { name, wanted, parent } (parent: the package the rule is nested in). */
export function listOverrides(pkg) {
  const direct = { ...pkg.devDependencies, ...pkg.optionalDependencies, ...pkg.dependencies };
  const nameOf = (key) => key.replace(/(?!^)@.*$/, '');
  const rules = [];
  const walk = (node, parent) => {
    for (const [key, value] of Object.entries(node)) {
      const name = key === '.' ? parent : nameOf(key);
      if (typeof value === 'string') {
        rules.push({ name, wanted: value.startsWith('$') ? direct[value.slice(1)] ?? value : value, parent: key === '.' ? null : parent });
      } else if (value && typeof value === 'object') walk(value, name);
    }
  };
  walk(pkg.overrides ?? {}, null);
  return rules;
}

/** Every installed package: { name, version, dir, dependencies }. */
export function listInstalled(root) {
  const found = [], seen = new Set();
  const scan = (modules) => {
    if (!existsSync(modules)) return;
    for (const entry of readdirSync(modules)) {
      if (entry.startsWith('.')) continue;
      const names = entry.startsWith('@') ? readdirSync(join(modules, entry)).map((n) => `${entry}/${n}`) : [entry];
      for (const name of names) {
        const dir = join(modules, name), file = join(dir, 'package.json');
        if (!existsSync(file)) continue;
        const real = realpathSync(dir);
        if (seen.has(real)) continue;
        seen.add(real);
        try {
          const pkg = readJson(file);
          found.push({ name: pkg.name ?? name, version: pkg.version ?? '', dir, dependencies: { ...pkg.optionalDependencies, ...pkg.dependencies } });
        } catch { /* a broken package.json is npm's problem, not ours */ }
        scan(join(dir, 'node_modules'));
      }
    }
  };
  scan(join(root, 'node_modules'));
  return found;
}

/** Copies of `name` that are built into the files of another package: { file, version }. */
export function findBundledCopies(pkg, name) {
  const short = name.split('/').pop().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (short.length < 4) return [];          // "tar", "ms": too many false matches in ordinary code
  // License banners such as "/*! @license DOMPurify 3.4.17" or "/*! marked v14.0.0". Bundlers keep them.
  const banner = new RegExp(`(?:/\\*!|@license|@preserve|^ \\*|^//!?)[^\\n]{0,40}?\\b${short}(?:\\.js)?[\\s@-]*(?:version\\s*)?v?(\\d+\\.\\d+\\.\\d+)`, 'gim');
  const copies = new Map();
  const scan = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') scan(path); continue; }
      if (!/\.(c|m)?js$/.test(entry.name) || statSync(path).size > MAX_FILE) continue;
      for (const match of readFileSync(path, 'utf8').matchAll(banner)) {
        const list = copies.get(match[1]) ?? [];
        if (list.at(-1) !== path) list.push(path);
        copies.set(match[1], list);
      }
    }
  };
  scan(pkg.dir);
  return [...copies].map(([version, files]) => ({ version, files }));
}

/** Check a project. Returns one result per override rule. */
export function check(root) {
  const pkg = readJson(join(root, 'package.json'));
  const installed = listInstalled(root);
  return listOverrides(pkg).map((rule) => {
    const copies = installed.filter((p) => p.name === rule.name);
    const users = installed.filter((p) => rule.name in p.dependencies && (!rule.parent || p.name === rule.parent));
    const problems = [], notes = [];
    if (!copies.length) notes.push('not installed: this rule does nothing');
    for (const copy of copies) {
      if (!rule.parent && satisfies(copy.version, rule.wanted) === false) {
        problems.push(`${relative(root, copy.dir)} is still ${copy.version}: delete node_modules and package-lock.json, then run npm install`);
      }
    }
    for (const user of users) {
      const asked = user.dependencies[rule.name];
      const copy = copies.find((c) => c.dir === join(user.dir, 'node_modules', rule.name)) ?? copies.find((c) => c.dir === join(root, 'node_modules', rule.name));
      if (!copy) continue;
      const inside = satisfies(copy.version, asked);
      if (inside === false) {
        const jump = parse(copy.version).n[0] !== parse(asked.replace(/^[^\d]*/, ''))?.n[0];
        notes.push(`${user.name}@${user.version} asks for ${asked} and gets ${copy.version}${jump ? ' (another major version: test it, including the install step)' : ''}`);
      } else if (inside && satisfies(copy.version, rule.wanted)) {
        notes.push(`${user.name}@${user.version} already allows ${copy.version}: you can probably remove this rule`);
      }
      for (const bundled of findBundledCopies(user, rule.name)) {
        if (satisfies(bundled.version, rule.wanted) === false) {
          problems.push(`${user.name}@${user.version} has its own copy of ${rule.name} ${bundled.version} inside its files, so the override does not reach it: `
            + bundled.files.slice(0, 3).map((f) => relative(root, f).split(sep).join('/')).join(', ') + (bundled.files.length > 3 ? ` and ${bundled.files.length - 3} more` : ''));
        }
      }
    }
    return { rule: rule.parent ? `${rule.parent} > ${rule.name}` : rule.name, wanted: rule.wanted, installed: [...new Set(copies.map((c) => c.version))], problems, notes };
  });
}

function main(args) {
  const root = resolve(args.find((a) => !a.startsWith('-')) ?? '.');
  if (!existsSync(join(root, 'package.json')) || !existsSync(join(root, 'node_modules'))) {
    console.error(`${root}: package.json or node_modules is missing. Run npm install first.`);
    return 2;
  }
  const results = check(root);
  if (args.includes('--json')) console.log(JSON.stringify(results, null, 2));
  else {
    if (!results.length) console.log('No overrides in package.json.');
    for (const r of results) {
      console.log(`${r.problems.length ? 'PROBLEM' : 'ok     '} ${r.rule} -> ${r.wanted} (installed: ${r.installed.join(', ') || 'none'})`);
      for (const text of [...r.problems, ...r.notes]) console.log(`        ${text}`);
    }
  }
  return results.some((r) => r.problems.length) ? 1 : 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) process.exitCode = main(process.argv.slice(2));
