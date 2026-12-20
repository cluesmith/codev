/**
 * Spec 2496: the Attention list's Put on ice…: the batch's choices (`IceManyForm`, shared with the workspace
 * tab) in the shared `AlertDialog` with the shared `Button`s. With every workspace shown and more than one
 * that has open items, it asks which workspace first.
 */

import { useEffect, useId, useState } from 'react';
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
  /**
   * The workspaces offered, by name; the first is chosen to start with. Not empty when the dialog opens; it may
   * empty while open (a read leaves no open item), and the dialog then stays, saying so, until closed.
   */
  workspaces: readonly IceWorkspace[];
  /** Puts `ids` of the workspace at `path` on ice; resolves to null when they went, else to why not. */
  onPut: (path: string, ids: string[], until: string | undefined) => Promise<string | null>;
  onClose: () => void;
}

export function IceManyDialog({ workspaces, onPut, onClose }: IceManyDialogProps) {
  const selectId = useId();
  const [path, setPath] = useState(workspaces[0]?.path ?? '');
  const [value, setValue] = useState<IceManyValue>(ICE_MANY_START);
  const [sending, setSending] = useState(false);
  // A refusal belongs to the workspace it was for: it is not shown against another one.
  const [refusal, setRefusal] = useState<{ path: string; name: string; text: string } | null>(null);
  const workspace: IceWorkspace | undefined = workspaces.find((ws) => ws.path === path) ?? workspaces[0];
  // The chosen workspace left the list: the choices start again on the one now shown.
  useEffect(() => {
    if (workspace !== undefined && workspace.path !== path) {
      setPath(workspace.path);
      setValue(ICE_MANY_START);
    }
  }, [workspace, path]);
  const choices = workspace !== undefined && workspace.path === path ? iceManyChoices(workspace.items) : [];
  const request = iceManyRequest(choices, value, new Date());
  const refusalShown = refusal === null ? null
    : refusal.path === workspace?.path ? refusal.text
      : workspaces.some((ws) => ws.path === refusal.path) ? null
        : `${refusal.name}: ${refusal.text}`;

  const put = async () => {
    if (sending || !request.ok || workspace === undefined) return;
    const target = workspace;
    setSending(true);
    setRefusal(null);
    const result = await onPut(target.path, request.ids, request.until);
    setSending(false);
    if (result === null) onClose();
    else setRefusal({ path: target.path, name: target.name, text: result });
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
      {workspaces.length > 1 && workspace !== undefined && (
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
      {refusalShown && <p className="decisions-error" role="alert">{refusalShown}</p>}
    </AlertDialog>
  );
}
