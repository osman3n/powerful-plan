import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

test('package metadata, files, and localized plugin metadata stay installable', () => {
  assert.equal(pkg.name, '@osman3n/dsh-powerful-plan');
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.exports['.'], './index.js');
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json');
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(pkg.repository.url, 'git+https://github.com/osman3n/powerful-plan.git');
  assert.ok(pkg.keywords.includes('dsh-plugin'));

  for (const file of [
    'index.js',
    'cordis.patch.yml',
    'bench/*.mjs',
    'locale/*.json',
    'README.md',
    'README.zh-CN.md',
    'README.zh-TW.md',
    'docs',
    'marketplace',
  ]) {
    assert.ok(pkg.files.includes(file), `package files should include ${file}`);
  }

  const localeDir = join(root, 'locale');
  const localeFiles = readdirSync(localeDir).filter((name) => name.endsWith('.json')).sort();
  assert.deepEqual(localeFiles, ['en.json', 'zh-Hans.json', 'zh-Hant.json', 'zh-TW.json', 'zh.json']);

  const descriptions = new Map();
  for (const file of localeFiles) {
    const localeId = file.slice(0, -'.json'.length);
    assert.match(localeId, /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/);
    const data = JSON.parse(readFileSync(join(localeDir, file), 'utf8'));
    assert.equal(data.meta.title, 'Powerful Plan', `${file} title`);
    assert.equal(typeof data.meta.description, 'string', `${file} description`);
    assert.ok(data.meta.description.trim().endsWith('。') || data.meta.description.trim().endsWith('.'), `${file} description is one complete sentence`);
    assert.ok(!data.meta.description.includes('\n'), `${file} description stays one line`);
    descriptions.set(localeId, data.meta.description);
  }

  assert.match(descriptions.get('en'), /headless, host-enforced plan mode/i);
  assert.match(descriptions.get('zh'), /计划模式/);
  assert.match(descriptions.get('zh-Hans'), /计划模式/);
  assert.match(descriptions.get('zh-Hant'), /計畫模式/);
  assert.match(descriptions.get('zh-TW'), /計畫模式/);

  assert.equal(descriptions.size, 5);
});
