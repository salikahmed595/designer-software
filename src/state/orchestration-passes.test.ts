import { describe, expect, it } from 'vitest';
import {
  PASSES, STAGES, activeStages, applyStageReports, approvePass, buildRegistry, canTransition, markExecuting, newOrchestration, nextPass,
  passStages, registrySummary, transition, viewStatus, type CheckedReport, type Orchestration,
} from './orchestration';

/** The studio flow diagram: comp → Gate 1 → colour → Gate 2 → sketch + line art → Gate 3 → structure check → Gate 4. */
describe('the passes and gates of the flow diagram', () => {
  it('runs the stages in the diagram order: colour comp, colour, then sketch and line art', () => {
    expect([...STAGES]).toEqual(['comp', 'color', 'sketch', 'line_art']);
    expect(PASSES.map((p) => [p.id, [...p.stages]])).toEqual([['comp', ['comp']], ['color', ['color']], ['lineart', ['sketch', 'line_art']]]);
    expect(PASSES.map((p) => p.gate)).toEqual(['Gate 1: approve the look', 'Gate 2: feedback on colour', 'Gate 3: feedback on line art']);
    expect(nextPass('comp')).toBe('color');
    expect(nextPass('color')).toBe('lineart');
    expect(nextPass('lineart')).toBe('done');
    expect(passStages('color')).toEqual(['color']);
    expect(activeStages('color')).toEqual(['comp', 'color']);
    expect(activeStages('done')).toEqual([...STAGES]);
  });

  it('a pass only runs and counts its own stages; later passes wait', () => {
    const reg = buildRegistry(null, { text: '' });
    const running = markExecuting(reg, activeStages('comp'));
    expect(running[0].stages.comp.status).toBe('executing');
    expect(running[0].stages.color.status).toBe('pending');
    const ok = (stage: 'comp'): CheckedReport => ({ stage, status: 'passed', reason: null, checkpoint: { file: 'c.ai', ok: true, sha256: 'x' }, captures: [{ file: 'e.png', ok: true }] });
    const after = applyStageReports(running, Object.fromEntries(reg.map((a) => [a.id, { comp: ok('comp') }])), activeStages('comp'));
    expect(after.every((a) => a.stages.comp.status === 'verifying' && a.stages.color.status === 'pending')).toBe(true);
    const passed = after.map((a) => ({ ...a, stages: { ...a.stages, comp: { ...a.stages.comp, status: 'passed' as const } } }));
    expect(registrySummary(passed, activeStages('comp'))).toBe('all_done');
    expect(registrySummary(passed)).toBe('needs_correction');
  });

  it('every pass ends at a designer gate; only the designer can approve it or send it back', () => {
    expect(canTransition('STAGE_VERIFYING', 'PASS_REVIEW', 'server')).toBe(true);
    expect(canTransition('PASS_REVIEW', 'PASS_APPROVED', 'server')).toBe(false);
    expect(canTransition('PASS_REVIEW', 'PASS_APPROVED', 'designer')).toBe(true);
    expect(canTransition('PASS_REVIEW', 'STAGE_CORRECTING', 'designer')).toBe(true);
    expect(canTransition('PASS_APPROVED', 'PRODUCTION', 'server')).toBe(true);
    expect(canTransition('PASS_APPROVED', 'ASSEMBLY', 'server')).toBe(true);
    expect(viewStatus('PASS_REVIEW')).toBe('review');
  });

  it('approving a gate needs the exact image the designer saw, then moves on to the next pass', () => {
    const at = 1;
    let o: Orchestration = newOrchestration(at);
    expect(o.pass).toBe('comp');
    for (const to of ['ART_DIRECTION_READY', 'CONCEPT_GENERATING', 'CONCEPT_QA', 'CONCEPT_REVIEW'] as const) o = (transition(o, to, { actor: 'server', reason: 'x', at }) as { orchestration: Orchestration }).orchestration;
    expect(approvePass(o, 'abc', 'designer', at).ok).toBe(false);
    o = { ...o, state: 'PASS_REVIEW', passCandidate: { pass: 'comp', sha256: 'abc', createdAt: at } };
    const stale = approvePass(o, 'old', 'designer', at);
    expect(stale.ok).toBe(false);
    const r = approvePass(o, 'abc', 'designer', 2);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.orchestration.state).toBe('PASS_APPROVED');
    expect(r.orchestration.pass).toBe('color');
    expect(r.orchestration.passCandidate).toBeNull();
    expect(r.orchestration.passApprovals).toEqual([{ pass: 'comp', sha256: 'abc', by: 'designer', at: 2 }]);
  });
});
