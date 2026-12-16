/**
 * Spec 2045: pieces every Machine row shares: the two open icons (R9) and the state glyph (R8).
 *
 * The icons are React Aria's `Link` and `Button`, not native elements: inside a tree row a native
 * control's press would also reach the row (and open or close it); React Aria's own controls keep
 * their press to themselves. React Aria does not pass `title` through, so each icon's tooltip is
 * on a span around it.
 */

import { Component } from 'react';
import type { ErrorInfo, ReactNode } from 'react';
import { Button, Link } from 'react-aria-components';
import CodeXml from 'lucide-react/icons/code-xml';
import SquareTerminal from 'lucide-react/icons/square-terminal';
import type { MachineIdeAvailability } from '@cluesmith/codev-types';
import type { MachineGlyph } from './machineTree.js';
import type { DashboardTarget, IdeTarget } from './targets.js';

/** The IDE's availability before the agents read has said it. */
export const IDE_NOT_KNOWN_YET: MachineIdeAvailability = {
  available: false,
  reason: 'Whether the Codev IDE is available is not known yet.',
};

/**
 * Issue #2344: a workspace's IDE availability, for both views: what a host that embeds them says for
 * it (`ideFor`) where it gives that, else the view's one `ide`; not known yet while that is null.
 */
export function ideAvailability(
  path: string,
  ide: MachineIdeAvailability | null,
  ideFor: ((path: string) => MachineIdeAvailability | null) | undefined,
): MachineIdeAvailability {
  return (ideFor ? ideFor(path) : ide) ?? IDE_NOT_KNOWN_YET;
}

/** Every link on the panel opens another tab, never this one (R9), and leaves it no opener. */
export const NEW_TAB = { target: '_blank', rel: 'noopener' } as const;

/** The IDE icon's accessible name while it is disabled: the target, then why it cannot be opened. */
export function disabledIdeLabel(ide: IdeTarget): string {
  return `${ide.label} (not available: ${ide.disabledReason})`;
}

export function OpenIcons({ dashboard, ide, onOpenIde }: {
  dashboard: DashboardTarget;
  ide: IdeTarget;
  onOpenIde: (folder: string) => void;
}) {
  const disabled = ide.disabledReason !== null;
  return (
    <span className="codev-machine-icons">
      <span className="codev-machine-icon-tip" title={dashboard.label}>
        <Link className="codev-machine-icon" href={dashboard.href} {...NEW_TAB} aria-label={dashboard.label}>
          <SquareTerminal aria-hidden="true" focusable="false" size={16} />
        </Link>
      </span>
      <span className="codev-machine-icon-tip" title={disabled ? `Not available: ${ide.disabledReason}` : ide.label}>
        <Button
          className="codev-machine-icon"
          aria-label={disabled ? disabledIdeLabel(ide) : ide.label}
          isDisabled={disabled}
          onPress={() => onOpenIde(ide.folder)}
        >
          <CodeXml aria-hidden="true" focusable="false" size={16} />
        </Button>
      </span>
    </span>
  );
}

/** The terminal icon's name on the Machine Manager's row. */
export const MACHINE_MANAGER_OPEN_LABEL = "Open the Machine Manager's terminal";

/**
 * Issue #2376: the Machine Manager's row's one icon, the terminal, in the place every other row's is;
 * no editor icon beside it.
 */
export function MachineManagerIcon({ href }: { href: string }) {
  return (
    <span className="codev-machine-icons">
      <span className="codev-machine-icon-tip" title={MACHINE_MANAGER_OPEN_LABEL}>
        <Link className="codev-machine-icon" href={href} {...NEW_TAB} aria-label={MACHINE_MANAGER_OPEN_LABEL}>
          <SquareTerminal aria-hidden="true" focusable="false" size={16} />
        </Link>
      </span>
      <span className="codev-machine-icon-space" aria-hidden="true" />
    </span>
  );
}

/**
 * Issue #2376: "the Machine Manager" in the tab's texts: a link to its page, in another tab, where the
 * host gives one; else its name alone. It names no place on the page.
 */
export function MachineManagerMention({ href }: { href: string | null }) {
  if (href === null) return <>the Machine Manager</>;
  return <a href={href} {...NEW_TAB}>the Machine Manager</a>;
}

/**
 * A state's glyph: a filled circle (working), a diamond (asking), a ring (idle), a dash (stopped).
 * Shape and colour both differ (R8, R20). `label` is its text alternative and tooltip; null for a
 * glyph beside its own word (the legend), which is then hidden from assistive technology.
 */
export function StateGlyph({ glyph, label }: { glyph: MachineGlyph; label: string | null }) {
  const className = `codev-machine-glyph codev-machine-glyph--${glyph}`;
  if (label === null) return <span className={className} aria-hidden="true" />;
  return <span className={className} role="img" aria-label={label} title={label} />;
}

/** A time of day for "As read at 14:02", in the viewer's locale. */
export function formatReadTime(epochMs: number): string {
  return new Date(epochMs).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

/**
 * One section of the view behind its own error boundary: a section that cannot be drawn says so in
 * a line, and the others stay usable (the page is the person's way in to every workspace).
 */
export class SectionBoundary extends Component<{ name: string; children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(`The Machine view's ${this.props.name} could not be shown:`, error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <p className="codev-machine-note codev-machine-note--error" role="alert">
          The {this.props.name} could not be shown: {this.state.error.message}
        </p>
      );
    }
    return this.props.children;
  }
}
