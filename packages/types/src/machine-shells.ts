/**
 * Machine shells (Spec 2225): shells opened from Tower's machine page, belonging to no workspace.
 * The one contract `GET`/`POST /api/machine-shells`, `DELETE /api/machine-shells/<id>` and the
 * machine page's left pane read.
 */

/**
 * - `running`: Tower holds its terminal; `id` connects to it as any terminal's does.
 * - `unreachable`: its session process is alive but Tower could not connect to it. Tower tries
 *   again when the list is read, at most once every 30 seconds. It cannot be closed meanwhile.
 *
 * A shell that has ended is not listed: its record is gone.
 */
export type MachineShellState = 'running' | 'unreachable';

export interface MachineShell {
  /** Tower's id for it, which is also its terminal's id. */
  id: string;
  /** "Shell 1" at first; what `afx rename` inside it set since. */
  name: string;
  state: MachineShellState;
  /** For a person to read: why it is unreachable, naming its process. Present only for `unreachable`. */
  reason?: string;
}

/** `GET /api/machine-shells`: every machine shell, by number. */
export interface MachineShellsResponse {
  shells: MachineShell[];
}

/** `POST /api/machine-shells`: the shell just opened. */
export interface MachineShellResponse {
  shell: MachineShell;
}

/**
 * Why a machine-shell request was refused:
 * - `STARTING_UP` (503): Tower has not reconnected its terminals yet; read again shortly.
 * - `MAX_SESSIONS` (503): Tower is at its terminal limit; nothing was started.
 * - `SHELL_FAILED` (500): the shell could not be opened, or closing could not end its process.
 * - `NOT_FOUND` (404): no listed machine shell has that id (it has ended, or it is not one).
 * - `UNREACHABLE` (409): its process is alive but Tower cannot reach it, so it cannot be closed.
 */
export type MachineShellRefusalCode = 'STARTING_UP' | 'MAX_SESSIONS' | 'SHELL_FAILED' | 'NOT_FOUND' | 'UNREACHABLE';

/** A refusal's body: `message` is the sentence the page shows. */
export interface MachineShellRefusal {
  error: MachineShellRefusalCode;
  message: string;
}
