import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { LOCALES } from '../src/i18n/locales';

/**
 * The catalogues have to stay in step.
 *
 * A missing key does not crash next-intl in production — it renders the key
 * path, so a farmer sees "health.stressed" where a sentence should be. That is
 * exactly the kind of thing nobody notices until it is on a projector, and it
 * only shows up in the language nobody on the team reads.
 */
const MESSAGES = path.resolve(__dirname, '../messages');

type Tree = { [key: string]: string | Tree };

function load(locale: string): Tree {
  return JSON.parse(fs.readFileSync(path.join(MESSAGES, `${locale}.json`), 'utf8'));
}

function flatten(tree: Tree, prefix = ''): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(tree)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') out.set(full, value);
    else for (const [k, v] of flatten(value, full)) out.set(k, v);
  }
  return out;
}

/** `{name}` and `{count, plural, ...}` alike — the identifier is what matters. */
function placeholders(message: string): Set<string> {
  return new Set(
    [...message.matchAll(/\{\s*([a-zA-Z0-9_]+)/g)].map((match) => match[1])
  );
}

describe('translation catalogues', () => {
  const english = flatten(load('en'));

  it('ships a catalogue for every locale offered in the switcher', () => {
    for (const locale of LOCALES) {
      assert.ok(
        fs.existsSync(path.join(MESSAGES, `${locale}.json`)),
        `${locale} is in LOCALES but has no messages/${locale}.json`
      );
    }
  });

  for (const locale of LOCALES.filter((l) => l !== 'en')) {
    it(`${locale} has exactly the same keys as en`, () => {
      const other = flatten(load(locale));
      const missing = [...english.keys()].filter((key) => !other.has(key));
      const extra = [...other.keys()].filter((key) => !english.has(key));
      assert.deepEqual(missing, [], `missing from ${locale}`);
      assert.deepEqual(extra, [], `not in en, so never rendered: ${locale}`);
    });

    it(`${locale} keeps every placeholder its English message uses`, () => {
      // A dropped {pct} silently renders a sentence with a hole in it, and a
      // renamed one throws at render time in the middle of a demo.
      const other = flatten(load(locale));
      for (const [key, source] of english) {
        const wanted = placeholders(source);
        const got = placeholders(other.get(key)!);
        for (const name of wanted) {
          assert.ok(got.has(name), `${locale}: ${key} is missing {${name}}`);
        }
      }
    });

    it(`${locale} is actually translated, not copied`, () => {
      // Both scripts here are Devanagari, so an untouched English string is a
      // catalogue that was stubbed and never finished.
      const other = flatten(load(locale));
      const untranslated = [...english]
        .filter(([key, source]) => source.length > 12 && other.get(key) === source)
        .map(([key]) => key);
      assert.deepEqual(untranslated, [], `left in English in ${locale}`);
    });
  }
});

describe('the language switcher', () => {
  const APP = path.resolve(__dirname, '../src/app');

  function walk(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return walk(full);
      return entry.name.endsWith('.tsx') ? [full] : [];
    });
  }

  const has = (file: string) => /LanguageSwitcher/.test(fs.readFileSync(file, 'utf8'));

  /** A page inherits chrome from every layout above it, so the switcher counts
   *  as present if the page or any ancestor layout renders it. */
  function covered(page: string): boolean {
    if (has(page)) return true;
    let dir = path.dirname(page);
    while (dir.startsWith(APP)) {
      const layout = path.join(dir, 'layout.tsx');
      if (fs.existsSync(layout) && has(layout)) return true;
      if (dir === APP) break;
      dir = path.dirname(dir);
    }
    return false;
  }

  it('is reachable from every page', () => {
    // Someone handed a phone in a language they cannot read must be able to
    // fix it from wherever they happen to be — including the landing page and
    // the sign-in screen, before anything is known about them.
    const offenders = walk(APP)
      .filter((file) => path.basename(file) === 'page.tsx')
      .filter((page) => !covered(page))
      .map((page) => path.relative(APP, page));

    assert.deepEqual(offenders, [], 'these pages offer no way to change language');
  });
});
