/**
 * Spec 2045 (R1): the machine line. Muted when all is well; a figure that needs attention is in the
 * warning colour and says in words what is wrong (`machineLine.ts`). Issue #2060: it is the
 * Overview's Machine block, and `details` is that block's "Machine details" link to the Machine tab.
 */

import type { ReactNode } from 'react';
import { buildMachineLine } from './machineLine.js';
import type { MachineLine as MachineLineModel, MachineLineInput } from './machineLine.js';
import { formatReadTime } from './MachineParts.js';

function noteText(note: NonNullable<MachineLineModel['note']>): string {
  switch (note.kind) {
    case 'reading':
      return "Reading the machine's status…";
    case 'unavailable':
      return `The machine's status is unavailable: ${note.error}`;
    case 'last-reading':
      return `As read at ${formatReadTime(Date.parse(note.readAt))}; the latest read failed: ${note.error}`;
  }
}

export function MachineLine({ input, details }: { input: MachineLineInput; details: ReactNode }) {
  const line = buildMachineLine(input);
  return (
    <div className="codev-machine-machine" data-attention={line.attention ? 'true' : undefined}>
      <ul className="codev-machine-machine__figures" aria-label="The machine">
        {line.figures.map((figure) => (
          <li
            key={figure.key}
            className="codev-machine-machine__figure"
            data-tone={figure.tone}
            title={figure.detail ?? undefined}
          >
            {figure.text}
          </li>
        ))}
      </ul>
      {line.note && <p className="codev-machine-machine__note" role="status">{noteText(line.note)}</p>}
      {details}
    </div>
  );
}
