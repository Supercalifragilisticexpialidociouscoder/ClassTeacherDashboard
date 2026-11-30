/** What a student should do next for one task, in one short phrase. */
export function nextAction(t: { type: string; status: string; selection_mode?: string | null }, my: { status: string; topic?: unknown } | null): string | null {
  if (!my || t.status === 'cancelled') return null;
  if (t.type === 'lab') {
    const lab = (my as any).lab;
    switch (my.status) {
      case 'pending':
      case 'overdue': return lab?.stepsComplete ? `Continue — ${lab.stepsComplete} of ${lab.stepsTotal} steps done` : 'Start the practical';
      case 'returned': return 'Fix the steps your teacher marked';
      default: return null;
    }
  }
  if (t.type === 'ppt') {
    switch (my.status) {
      case 'awaiting_allocation': return 'Waiting for your teacher to assign topics';
      case 'pending':
      case 'overdue': return !my.topic && t.selection_mode !== 'auto' ? 'Choose a topic' : 'Upload your slides';
      case 'returned': return 'Upload corrected slides';
      default: return null;
    }
  }
  switch (my.status) {
    case 'pending':
    case 'overdue': return 'Hand it in to your class representative';
    case 'correction_required': return 'Fix it and hand it in again';
    case 'verified': return 'Checked by your CR';
    default: return null;
  }
}

export const TODO = ['awaiting_allocation', 'pending', 'overdue', 'returned', 'correction_required'];
export const DONE = ['submitted', 'late', 'collected', 'verified', 'approved'];
