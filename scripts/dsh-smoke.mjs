#!/usr/bin/env node
/**
 * Boot smoke: install this checkout into a throwaway DSH_HOME, let DSH build a
 * fresh headless profile, verify the composed config includes the planner, and
 * boot the real CLI with `--help` so plugin activation is exercised.
 *
 * It never starts a model turn and never reads or writes the user's own DSH
 * profile. Run with `--keep` to inspect the temporary profile afterwards.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const keep = process.argv.includes('--keep');
const root = mkdtempSync(join(tmpdir(), 'dsh-powerful-planner-smoke-'));
const home = join(root, 'home');
const env = { ...process.env, DSH_HOME: home };
const shell = process.platform === 'win32';

function quote(value) {
  return `"${String(value).replaceAll('"', '\\"')}"`;
}

function run(label, args) {
  // Keep the executable bare: cmd.exe does not search PATH for a quoted
  // command name, and the Windows DSH wrapper is a .cmd file.
  const command = `dsh ${args.map(quote).join(' ')}`;
  const result = spawnSync(command, {
    cwd: root,
    env,
    encoding: 'utf8',
    shell,
    timeout: 120_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${label} failed with exit ${result.status}\n--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}`,
    );
  }
  return result;
}

let failed = false;
try {
  const created = run('create isolated profile', ['--profile', 'smoke', '--from-default-profile', 'headless', '--help']);
  if (!/Usage: dsh/i.test(created.stdout)) throw new Error('DSH help did not look like the headless app.');

  // `link:` keeps this checkout as the single source of the plugin.
  const linkSpec = `link:${repoRoot.replaceAll('\\', '/')}`;
  run('install local plugin', ['plugin', '--profile', 'smoke', 'add', linkSpec]);

  // Exercise the documented profile-level config override in the same boot.
  writeFileSync(
    join(home, 'profiles', 'smoke', 'cordis.patch.yml'),
    [
      '- id: powerful-planner',
      '  config:',
      '    checkTimeoutMs: 30000',
      '    extraReadOnlyTools:',
      '      - mcp__smoke_read',
      '',
    ].join('\n'),
    'utf8',
  );

  const dumped = run('dump composed config', ['--profile', 'smoke', '--dump-config']);
  for (const needle of [
    '@osman3n/dsh-powerful-planner',
    'id: powerful-planner',
    'checkTimeoutMs: 30000',
    'mcp__smoke_read',
  ]) {
    if (!dumped.stdout.includes(needle)) {
      throw new Error(`The composed profile is missing ${JSON.stringify(needle)}.`);
    }
  }

  // This is the real DSH boot with plugin activation. No model call is made.
  const booted = run('boot isolated profile', ['--profile', 'smoke', '--help']);
  if (!/Usage: dsh/i.test(booted.stdout)) throw new Error('The booted app did not print help.');
  if (/powerful[- ]?planner/i.test(booted.stderr) || /(error|exception|failed).*(powerful[- ]?planner|guard|command)/i.test(booted.stderr)) {
    throw new Error(`The boot reported a planner diagnostic:\n${booted.stderr}`);
  }

  console.log('DSH smoke passed: isolated profile created, plugin linked, config override composed, real CLI booted with no planner diagnostics.');
  console.log(`Temporary DSH_HOME: ${home}`);
} catch (error) {
  failed = true;
  console.error(error instanceof Error ? error.message : String(error));
} finally {
  if (!keep) {
    try {
      rmSync(root, { recursive: true, force: true });
    } catch (error) {
      console.error(`Could not remove temporary smoke directory ${root}: ${error instanceof Error ? error.message : String(error)}`);
      failed = true;
    }
  } else {
    console.log('Kept the temporary smoke directory (--keep).');
  }
}
process.exitCode = failed ? 1 : 0;
