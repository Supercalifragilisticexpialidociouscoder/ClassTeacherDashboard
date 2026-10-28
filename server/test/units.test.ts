import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { makePdf, makePptx, makeZip } from '../scripts/lib/sample-files.js';
import { parseCsv, toCsv } from '../src/lib/csv.js';
import { applyPenalty, evaluateTiming } from '../src/lib/deadlines.js';
import { contentDisposition, detectFileKind, safeFilename } from '../src/lib/fileType.js';
import { physicalStatus, pptStatus } from '../src/lib/status.js';

const deadline = new Date('2026-11-10T18:29:59.999Z'); // 23:59:59.999 IST
const cutoff = new Date('2026-11-12T18:30:00.000Z');
const policy = { effective_deadline: deadline, final_cutoff: cutoff, late_policy: 'percent_per_day' as const, late_penalty_percent: 10, late_penalty_cap_percent: 30 };

describe('deadline boundaries', () => {
  it('treats the exact deadline instant as on time and one millisecond later as late', () => {
    expect(evaluateTiming(policy, deadline)).toMatchObject({ accepted: true, late: false, penaltyPercent: 0 });
    const justLate = evaluateTiming(policy, new Date(deadline.getTime() + 1));
    expect(justLate).toMatchObject({ accepted: true, late: true, daysLate: 1, penaltyPercent: 10 });
  });

  it('accepts at the exact cutoff and rejects after it', () => {
    expect(evaluateTiming(policy, cutoff).accepted).toBe(true);
    expect(evaluateTiming(policy, new Date(cutoff.getTime() + 1)).accepted).toBe(false);
  });

  it('applies per-day penalties with a cap, and flat penalties once', () => {
    const p = { ...policy, final_cutoff: new Date(deadline.getTime() + 10 * 86_400_000) };
    expect(evaluateTiming(p, new Date(deadline.getTime() + 2 * 86_400_000)).penaltyPercent).toBe(20);
    expect(evaluateTiming(p, new Date(deadline.getTime() + 5 * 86_400_000)).penaltyPercent).toBe(30);
    expect(evaluateTiming({ ...p, late_policy: 'flat_percent', late_penalty_percent: 15 }, new Date(deadline.getTime() + 5 * 86_400_000)).penaltyPercent).toBe(15);
    expect(evaluateTiming({ ...p, late_policy: 'no_penalty' }, new Date(deadline.getTime() + 86_400_000)).penaltyPercent).toBe(0);
    expect(applyPenalty(18, 25)).toBe(13.5);
  });

  it('classifies pending, overdue and missing distinctly', () => {
    const before = new Date(deadline.getTime() - 1000);
    const between = new Date(deadline.getTime() + 1000);
    const after = new Date(cutoff.getTime() + 1000);
    expect([pptStatus(policy, 'pending', before), pptStatus(policy, 'pending', between), pptStatus(policy, 'pending', after)]).toEqual(['pending', 'overdue', 'missing']);
    expect(pptStatus(policy, null, before)).toBe('awaiting_allocation');
    expect(pptStatus(policy, 'submitted_late', after)).toBe('late');
    expect(physicalStatus(policy, 'collected', after)).toBe('collected');
    expect(physicalStatus(policy, 'not_collected', between)).toBe('overdue');
  });
});

describe('file signature detection', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cf-ft-'));
  const write = (name: string, data: Buffer) => { const p = path.join(dir, name); fs.writeFileSync(p, data); return p; };

  it('recognises PDF, PPTX and plain ZIP by content', async () => {
    expect(await detectFileKind(write('a.bin', makePdf(['x'])))).toBe('pdf');
    expect(await detectFileKind(write('b.bin', makePptx('deck')))).toBe('pptx');
    expect(await detectFileKind(write('c.bin', makeZip({ 'readme.txt': 'hi' })))).toBe('zip');
  });

  it('rejects unknown content such as executables and scripts', async () => {
    expect(await detectFileKind(write('d.bin', Buffer.from('MZ\x90\x00\x03\x00\x00\x00'.repeat(4))))).toBeNull();
    expect(await detectFileKind(write('e.bin', Buffer.from('<script>alert(1)</script>')))).toBeNull();
  });

  it('sanitises filenames and header values', () => {
    expect(safeFilename('../../etc/passwd')).toBe('passwd');
    expect(safeFilename('Network <Topic> "final".pptx')).toBe('Network _Topic_ _final_.pptx');
    expect(contentDisposition('Résumé.pdf')).toContain("filename*=UTF-8''R%C3%A9sum%C3%A9.pdf");
  });
});

describe('CSV', () => {
  it('neutralises spreadsheet formulas and quotes properly', () => {
    const csv = toCsv([{ a: '=HYPERLINK("x")', b: 'x,y' }], [{ key: 'a', label: 'A', value: (r) => r.a }, { key: 'b', label: 'B', value: (r) => r.b }]);
    expect(csv).toBe(`A,B\r\n"'=HYPERLINK(""x"")","x,y"\r\n`);
  });

  it('parses quoted fields and blank lines', () => {
    expect(parseCsv('roll_number,full_name\n"001","Rao, Anitha"\n\n002,Kumar\n')).toEqual([['roll_number', 'full_name'], ['001', 'Rao, Anitha'], ['002', 'Kumar']]);
  });
});
