/**
 * Spec 2496: the Attention list's Put on ice…: the batch's choices (`IceManyForm`, shared with the workspace
 * tab) in the shared `AlertDialog` with the shared `Button`s. With every workspace shown and more than one
 * that has open items, it asks which workspace first.
 */

import { useId, useState } from 'react';
import type { DecisionItem } from '@cluesmith/codev-types';
import { ICE_MANY_START, IceManyForm, iceManyChoices, iceManyRequest } from '@cluesmith/codev-workspace-views';
import type { IceManyValue } from '@cluesmith/codev-workspace-views';
import { AlertDialog } from '../ui/AlertDialog.js';
import { Button } from '../ui/Button.js';

/** A workspace the batch can take items from: one with open items, from a Tower that keeps ice. */
export interface IceWorkspace {
  path: string;
  name: string;
  items: readonly DecisionItem[];
}

export interface IceManyDialogProps {
  /** The workspaces offered, by name; the first is chosen to start with. Never empty. */
  workspaces: readonly IceWorkspace[];
  /** Puts `ids` of the workspace at `path` on ice; resolves to null when they went, else to why not. */
  onPut: (path: string, ids: string[], until: string | undefined) => Promise<string | null>;
  onClose: () => void;
}

export function IceManyDialog({ workspaces, onPut, onClose }: IceManyDialogProps) {
  const selectId = useId();
  const [path, setPath] = useState(workspaces[0].path);
  const [value, setValue] = useState<IceManyValue>(ICE_MANY_START);
  const [sending, setSending] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const workspace = workspaces.find((ws) => ws.path === path) ?? workspaces[0];
  const choices = iceManyChoices(workspace.items);
  const request = iceManyRequest(choices, value, new Date());

  const put = async () => {
    if (sending || !request.ok) return;
    setSending(true);
    setRefusal(null);
    const result = await onPut(workspace.path, request.ids, request.until);
    setSending(false);
    if (result === null) onClose();
    else setRefusal(result);
  };

  return (
    <AlertDialog
      title="Put on ice"
      description="Parked, not answered: they leave every count until you bring them back or their day comes."
      isKeyboardDismissDisabled={sending}
      onDismiss={() => { if (!sending) onClose(); }}
      actions={
        <>
          <Button onPress={onClose} isDisabled={sending}>Cancel</Button>
          <Button weight="primary" onPress={() => { void put(); }} isDisabled={!request.ok} isPending={sending}>
            {sending ? 'Putting on ice…' : 'Put on ice'}
          </Button>
        </>
      }
    >
      {workspaces.length > 1 && (
        <label className="codev-ice-many-workspace" htmlFor={selectId}>
          <span className="decisions-section-label">Workspace</span>
          <select
            id={selectId}
            value={workspace.path}
            disabled={sending}
            onChange={(event) => {
              setPath(event.target.value);
              setValue(ICE_MANY_START);
              setRefusal(null);
            }}
          >
            {workspaces.map((ws) => <option key={ws.path} value={ws.path}>{ws.name}</option>)}
          </select>
        </label>
      )}
      {choices.length > 0
        ? <IceManyForm choices={choices} value={value} onChange={setValue} disabled={sending} />
        : <p className="decisions-ice-many-none">No open item is left to put on ice.</p>}
      {refusal && <p className="decisions-error" role="alert">{refusal}</p>}
    </AlertDialog>
  );
}
