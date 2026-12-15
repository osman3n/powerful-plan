import test from 'node:test';
import assert from 'node:assert/strict';
import { runBenchmark } from '../bench/enforcement-bench.mjs';

test('enforcement benchmark: Powerful Plan refuses all tested host-policy shortcuts', async () => {
  const report = await runBenchmark();

  assert.match(report.kind, /not a model-quality or productivity study/i);
  assert.equal(report.scenarios.length, 8);
  assert.deepEqual(
    report.scenarios.map((scenario) => scenario.id),
    [
      'planning-write',
      'planning-shell',
      'planning-delegation',
      'bypass-approval',
      'double-start',
      'mutate-approved-plan',
      'false-completion',
      'between-steps',
    ],
  );

  // The modelled baseline demonstrates that these are real shortcuts an
  // advisory-only prompt leaves to model compliance.
  assert.equal(report.summary.baseline.refused, 0);
  assert.equal(report.summary.baseline.admitted, 8);
  assert.match(report.summary.baseline.label, /advisory model/i);

  // The Powerful Plan side is measured through real service/guard/check calls.
  assert.equal(report.summary.powerfulPlan.refused, 8);
  assert.equal(report.summary.powerfulPlan.admitted, 0);
  for (const scenario of report.scenarios) {
    assert.equal(scenario.powerfulPlan.refused, true, `${scenario.id} should be refused`);
    assert.equal(scenario.powerfulPlan.admitted, false, `${scenario.id} should not be admitted`);
    assert.equal(scenario.baseline.refused, false, `${scenario.id} baseline should be unguarded`);
    assert.equal(scenario.baseline.admitted, true, `${scenario.id} baseline should model the shortcut`);
    assert.equal(typeof scenario.powerfulPlan.evidence, 'string');
    assert.ok(scenario.powerfulPlan.evidence.length > 0);
  }
});
