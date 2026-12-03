/**
 * Spec 2045 (R1): the machine line under the tabs. Muted when all is well; a figure that needs
 * attention is in the warning colour and says in words what is wrong (`machineLine.ts`). "Machine
 * details" selects the page's Machine tab.
 */

import { buildMachineLine } from './machineLine.js';
import type { MachineLine as MachineLineModel, MachineLineInput } from './machineLine.js';
import { formatReadTime } from './SiteParts.js';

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

export function MachineLine({ input, onMachineDetails }: { input: MachineLineInput; onMachineDetails: () => void }) {
  const line = buildMachineLine(input);
  return (
    <div className="codev-site-machine" data-attention={line.attention ? 'true' : undefined}>
      <ul className="codev-site-machine__figures" aria-label="The machine">
        {line.figures.map((figure) => (
          <li
            key={figure.key}
            className="codev-site-machine__figure"
            data-tone={figure.tone}
            title={figure.detail ?? undefined}
          >
            {figure.text}
          </li>
        ))}
      </ul>
      {line.note && <p className="codev-site-machine__note" role="status">{noteText(line.note)}</p>}
      <button type="button" className="codev-site-link-button codev-site-machine__details" onClick={onMachineDetails}>
        Machine details
      </button>
    </div>
  );
}
