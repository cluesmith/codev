import * as vscode from 'vscode';
import { spawnCodevCli } from '../cli-process.js';
import { isIssueId } from '../issue-id.js';
import { profileArgs } from './profile-choice.js';
import { pickProfile } from './profile-pick.js';

/**
 * Codev: Spawn Builder.
 *
 * Two entry points:
 *  - No arg (command palette): full flow — issue input → protocol → profile → optional branch.
 *  - `issueArg` provided (Backlog row-click / context menu): the issue is
 *    already known, so jump straight to the protocol pick, then the profile,
 *    and spawn. The branch prompt is skipped too — starting work on a backlog
 *    issue means a fresh branch.
 *
 * The profile (Spec 2178) is picked by the person and asked only when there is one to choose. No
 * argument names one, and an `issueArg` that is not an issue id is refused: the command relay
 * passes it from outside, and `afx spawn` would read one starting with `-` as a flag.
 *
 * `afx spawn` resolves its workspace from its cwd, so it runs in
 * `workspacePath`, this window's Tower workspace (the parent workspace in a
 * builder-worktree window). Without one it refuses before prompting: in the
 * extension host's own cwd it would spawn into whichever project that is.
 */
export async function spawnBuilder(issueArg: string | undefined, workspacePath: string | null): Promise<void> {
  if (!workspacePath) {
    vscode.window.showErrorMessage('Codev: Spawn Builder needs a Codev workspace open in this window.');
    return;
  }
  let issueNumber = issueArg;
  if (!issueNumber) {
    issueNumber = await vscode.window.showInputBox({
      prompt: 'Issue number',
      placeHolder: '42',
    });
    if (!issueNumber) { return; }
  }
  if (!isIssueId(issueNumber)) {
    vscode.window.showErrorMessage(`Codev: "${issueNumber}" is not an issue (a number such as 42, or a key such as ENG-123).`);
    return;
  }

  const protocol = await vscode.window.showQuickPick(
    ['spir', 'aspir', 'pir', 'air', 'bugfix', 'tick'],
    { placeHolder: 'Select protocol' },
  );
  if (!protocol) { return; }

  const pick = await pickProfile('builder', workspacePath);
  if (pick.kind === 'stop') { return; }

  const args = ['spawn', issueNumber, '--protocol', protocol, ...profileArgs(pick.choice)];

  if (!issueArg) {
    const branch = await vscode.window.showInputBox({
      prompt: 'Branch name (optional — leave empty for new branch)',
      placeHolder: 'feature/my-branch',
    });
    if (branch) {
      args.push('--branch', branch);
    }
  }

  runAfxCommand(args, workspacePath);
}

function runAfxCommand(args: string[], cwd: string): void {
  const child = spawnCodevCli('afx', args, { cwd, detached: true, stdio: 'ignore' });
  child.on('error', (err: NodeJS.ErrnoException) => {
    const reason = err.code === 'ENOENT' ? 'afx was not found on PATH (install @cluesmith/codev)' : err.message;
    vscode.window.showErrorMessage(`Codev: could not run afx: ${reason}`);
  });
  child.unref();
  vscode.window.showInformationMessage(`Codev: Running afx ${args.join(' ')}`);
}
