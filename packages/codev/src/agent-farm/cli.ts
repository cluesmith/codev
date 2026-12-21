/**
 * Agent Farm CLI wrapper
 *
 * This module re-exports the agent-farm CLI logic so it can be invoked
 * programmatically from the main codev CLI.
 */

import { Command, Option } from 'commander';
import { start, stop } from './commands/index.js';
import { towerStart, towerStop, towerLog } from './commands/tower.js';
import { towerSweepHusks } from './commands/tower-sweep-husks.js';
import { ideStart, ideStop, ideStatus, ideInstall } from './commands/ide.js';
import { towerRegister, towerRetry, towerDeregister, towerCloudStatus, renderTimeReporting } from './commands/tower-cloud.js';
import { logger } from './utils/logger.js';
import { setCliOverrides } from './utils/config.js';
import { architectLaunchRequest } from './utils/architect-launch-flags.js';
import { getTowerClient } from './lib/tower-client.js';
import { towerPort } from './lib/tower-port.js';
import { readTowerBuild, renderInstalledBuild, renderTowerBuild } from './lib/tower-build.js';
import { version } from '../version.js';
import { parseIssueArg } from '../lib/issue-id.js';

/**
 * Show tower daemon status and cloud connection info.
 */
/** Every Tower-facing `--port`'s help: the order {@link towerPort} resolves it in. */
const TOWER_PORT_HELP = 'Tower port (default: CODEV_TOWER_PORT, which Tower sets in its terminals, else 4100)';

/**
 * A `--port` as given, checked (Spec 2041): undefined when absent, so the port then comes
 * from `CODEV_TOWER_PORT` or the default; an error when it is not a port.
 */
function portOption(raw: string | undefined): number | undefined {
  return raw === undefined ? undefined : towerPort(raw);
}

async function towerStatus(port?: number): Promise<void> {
  const client = getTowerClient(port);
  const towerPort = client.towerPort.port;

  logger.header('Tower Status');

  const status = await client.getStatus();
  if (status) {
    logger.kv('Daemon', `running on port ${towerPort}`);
    renderTowerBuild(await readTowerBuild(client), 'Build');
    if (status.instances) {
      const running = status.instances.filter((i) => i.running);
      const totalTerminals = status.instances.reduce((sum, i) => sum + (i.terminals?.length || 0), 0);
      logger.kv('Workspaces', `${running.length} active / ${status.instances.length} total`);
      logger.kv('Terminals', `${totalTerminals}`);
    }
  } else {
    logger.kv('Daemon', 'not running');
    renderInstalledBuild();
  }

  // Show cloud connection status
  await towerCloudStatus(towerPort);

  // Issue #2113: the reporting of the owner's time to Codev Cloud, while it is on
  if (status) renderTimeReporting((await client.getTunnelStatus())?.timeReporting);

  // Spec 1967: this Tower's name and its remote-messaging switch
  if (status) {
    const { renderTowerRemoteMessaging } = await import('./commands/peer-status.js');
    await renderTowerRemoteMessaging(client);
  }
}

/**
 * Run agent-farm CLI with given arguments
 */
export async function runAgentFarm(args: string[]): Promise<void> {
  const program = new Command();

  program
    .name('afx')
    .description('Agent Farm - Multi-agent orchestration for software development')
    .version(version);

  // Global options for command overrides
  program
    .option('--architect-cmd <command>', 'Override architect command')
    .option('--builder-cmd <command>', 'Override builder command')
    .option('--shell-cmd <command>', 'Override shell command');

  // Process global options before commands
  program.hook('preAction', (thisCommand) => {
    const opts = thisCommand.opts();
    const overrides: Record<string, string> = {};

    if (opts.architectCmd) overrides.architect = opts.architectCmd;
    if (opts.builderCmd) overrides.builder = opts.builderCmd;
    if (opts.shellCmd) overrides.shell = opts.shellCmd;

    if (Object.keys(overrides).length > 0) {
      setCliOverrides(overrides);
    }
  });

  // Workspace command group (per-workspace overview)
  const workspaceCmd = program
    .command('workspace')
    .description('Workspace overview - start/stop the workspace for this project');

  workspaceCmd
    .command('start')
    .description('Start the workspace overview')
    .option('--no-browser', 'Skip opening browser after start')
    .option('--profile <name>', "Start main on this profile (main must not be running; replaces the record kept after a stop); 'default' for the workspace's shell.architect")
    .option('--cmd <command>', 'Start main on a one-off command (with --harness and --a-human-explicitly-approved-this)')
    .option('--harness <name>', 'The harness that drives --cmd')
    .option('--a-human-explicitly-approved-this', "A person named this choice (needed for a one-off, or a profile marked \"choose\": \"person\")")
    .action(async (options: { browser: boolean; profile?: string; cmd?: string; harness?: string; aHumanExplicitlyApprovedThis?: boolean }) => {
      try {
        // Spec 2178 (R2): the global --architect-cmd is a program option, read from program.opts().
        const mainLaunch = architectLaunchRequest({
          profile: options.profile,
          cmd: options.cmd,
          harness: options.harness,
          approved: options.aHumanExplicitlyApprovedThis,
          architectCmd: program.opts().architectCmd,
        }, 'afx workspace start');
        await start({
          noBrowser: !options.browser,
          ...(mainLaunch ? { mainLaunch } : {}),
        });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  workspaceCmd
    .command('stop')
    .description('Stop all agent farm processes for this project')
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action(async (options: { port?: string }) => {
      try {
        await stop({ port: portOption(options.port) });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Spec 755: register an additional named architect terminal in the active workspace.
  workspaceCmd
    .command('add-architect')
    .description('Add a named architect terminal to the active workspace (multi-architect support)')
    .option('--name <name>', 'Explicit architect name (default: auto-numbered architect-<N>)')
    .option('--profile <name>', "Start it on this profile; 'default' for the workspace's shell.architect")
    .option('--cmd <command>', 'Start it on a one-off command (with --harness and --a-human-explicitly-approved-this)')
    .option('--harness <name>', 'The harness that drives --cmd')
    .option('--a-human-explicitly-approved-this', "A person named this choice (needed for a one-off, or a profile marked \"choose\": \"person\")")
    .action(async (options: { name?: string; profile?: string; cmd?: string; harness?: string; aHumanExplicitlyApprovedThis?: boolean }) => {
      const { workspaceAddArchitect } = await import('./commands/workspace-add-architect.js');
      try {
        // Spec 2178 (R2): the global --architect-cmd is a program option, read from program.opts().
        const launch = architectLaunchRequest({
          profile: options.profile,
          cmd: options.cmd,
          harness: options.harness,
          approved: options.aHumanExplicitlyApprovedThis,
          architectCmd: program.opts().architectCmd,
        }, 'afx workspace add-architect');
        await workspaceAddArchitect({ name: options.name, ...(launch ? { launch } : {}) });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Spec 786: remove a previously-added sibling architect. Refuses 'main'.
  workspaceCmd
    .command('remove-architect <name>')
    .description('Remove a sibling architect from the active workspace (cannot remove main)')
    .action(async (name: string) => {
      const { workspaceRemoveArchitect } = await import('./commands/workspace-remove-architect.js');
      try {
        await workspaceRemoveArchitect({ name });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Spec 1940: every workspace on this Tower and its agents, as addresses ready to paste.
  workspaceCmd
    .command('list')
    .description('List every workspace on this Tower with its agents, as addresses for afx send')
    .option('--json', 'Output machine-readable JSON')
    .action(async (options) => {
      const { workspaceList } = await import('./commands/workspace-list.js');
      try {
        await workspaceList({ json: options.json });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Spec 2041: set up a workspace from a repository — clone it, then launch it (adopting it).
  workspaceCmd
    .command('setup <repo> [dir]')
    .description('Clone a repository (https://, ssh://, user@host:path or an absolute path) and launch it as a workspace; without [dir], into machineManager.workspacesDir')
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action(async (repo: string, dir: string | undefined, options: { port?: string }) => {
      const { workspaceSetup } = await import('./commands/workspace-setup.js');
      try {
        await workspaceSetup({ repo, dir, port: portOption(options.port) });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Spec 2041: remove a stopped workspace — its directory, then Tower's records. Dry run unless --yes.
  // Issue #2362: --records-only forgets an entry at a protected place and touches nothing on disk.
  workspaceCmd
    .command('remove <workspace>')
    .description("Remove a stopped workspace's directory and Tower's records of it; <workspace> is its name, as `afx workspace list` prints it, or its directory. Without --yes, only report what would be deleted and what blocks it")
    .option('--yes', 'Delete; every check runs again first')
    .option('--force', 'Remove even with unsaved work (uncommitted, untracked, stashed or unpushed); never overrides the other refusals')
    .option('--records-only', "Only forget Tower's records of an entry at a protected place (the home directory, a filesystem root, the agent-farm directory, the Machine Manager's home); touches nothing on disk")
    .option('--a-human-explicitly-approved-this', 'A person is forgetting it (needed with --records-only --yes)')
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action(async (workspace: string, options: { yes?: boolean; force?: boolean; recordsOnly?: boolean; aHumanExplicitlyApprovedThis?: boolean; port?: string }) => {
      const { workspaceRemove } = await import('./commands/workspace-remove.js');
      try {
        await workspaceRemove({
          workspace,
          yes: options.yes === true,
          force: options.force === true,
          recordsOnly: options.recordsOnly === true,
          humanApproved: options.aHumanExplicitlyApprovedThis === true,
          port: portOption(options.port),
        });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Spec 2104: one archive of a workspace, its Tower rows and its agents' conversations.
  workspaceCmd
    .command('export [workspace]')
    .description("Write one archive of a workspace (its folder, Tower's rows of it and its agents' Claude Code conversations) for `afx workspace import` on another machine; [workspace] is a path or a name as `afx workspace list` prints it, default the one holding the current directory")
    .option('-o, --output <file>', 'The archive to write (default: <name>-<YYYYMMDD-HHMMSS>.codev-workspace.tar.gz here); never overwritten')
    .option('--include-env', 'Carry the workspace\'s .env, .env.* and .envrc files (left out by default)')
    .option('--exclude <pattern>', 'Leave out paths matching a gitignore-style pattern, relative to the workspace (repeatable)', (value: string, previous: string[]) => [...previous, value], [] as string[])
    .option('--no-attention-history', 'Leave out what was decided, asked and ended on the Attention page; an older Codev then takes the archive')
    .action(async (workspace: string | undefined, options: { output?: string; includeEnv?: boolean; exclude: string[]; attentionHistory: boolean }) => {
      const { workspaceExport } = await import('./commands/workspace-export.js');
      try {
        await workspaceExport({
          workspace,
          output: options.output,
          includeEnv: options.includeEnv === true,
          exclude: options.exclude,
          attentionHistory: options.attentionHistory,
        });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Spec 2104: put an exported workspace on this machine, as a copy until cutover.
  workspaceCmd
    .command('import <archive>')
    .description("Put a workspace from `afx workspace export` on this machine at the same absolute path, with Tower's records of it and its agents' conversations; it is a copy until you run `afx workspace cutover`")
    .option('--dry-run', 'Report every refusal and everything it would write; write nothing')
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action(async (archive: string, options: { dryRun?: boolean; port?: string }) => {
      const { workspaceImport } = await import('./commands/workspace-import.js');
      try {
        await workspaceImport({ archive, dryRun: options.dryRun === true, port: portOption(options.port) });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Spec 2104 (C6): declare, on the copy's machine, that an imported workspace is the live one.
  workspaceCmd
    .command('cutover [workspace]')
    .description("Make an imported copy the live workspace on this Tower: its copy label clears and its cron tasks fire. Codev does not stop the original; it prints what to run there. [workspace] is a path or a name as `afx workspace list` prints it, default the one holding the current directory")
    .option('-y, --yes', 'Do not ask; required when not run on a terminal')
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action(async (workspace: string | undefined, options: { yes?: boolean; port?: string }) => {
      const { workspaceCutover } = await import('./commands/workspace-cutover.js');
      try {
        await workspaceCutover({ workspace, yes: options.yes === true, port: portOption(options.port) });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Spec 1940: the workspace's explicit address name, for `<name>:architect` addresses.
  workspaceCmd
    .command('name [name]')
    .description('Set the name other workspaces address this workspace by (--clear removes it)')
    .option('--clear', 'Remove the explicit name; the workspace is addressed by its directory name again')
    .action(async (name: string | undefined, options: { clear?: boolean }) => {
      const { workspaceName } = await import('./commands/workspace-name.js');
      try {
        await workspaceName({ name, clear: options.clear });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Issue #829: revive builders whose shellper died (e.g. after machine reboot).
  workspaceCmd
    .command('recover')
    .description('Revive builders whose shellper died (e.g. after machine reboot)')
    .option('--apply', 'Actually respawn builders (default: dry-run preview only)')
    .option('--max-age <days>', 'Skip projects with status.yaml older than N days', '7')
    .option('--include-stale', 'Ignore --max-age (revive arbitrarily old projects)')
    .option('-y, --yes', 'Skip --apply confirmation prompt')
    .action(async (options: { apply?: boolean; maxAge?: string; includeStale?: boolean; yes?: boolean }) => {
      const { workspaceRecover } = await import('./commands/workspace-recover.js');
      try {
        const parsedMaxAge = options.maxAge ? parseInt(options.maxAge, 10) : undefined;
        if (parsedMaxAge !== undefined && (Number.isNaN(parsedMaxAge) || parsedMaxAge < 0)) {
          logger.error(`Invalid --max-age value: ${options.maxAge}`);
          process.exit(1);
        }
        await workspaceRecover({
          apply: options.apply,
          maxAge: parsedMaxAge,
          includeStale: options.includeStale,
          yes: options.yes,
        });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Deprecated alias: `afx dash` → `afx workspace`
  const dashCmd = program
    .command('dash')
    .description('(deprecated) Use "afx workspace" instead')
    .hook('preAction', () => {
      logger.warn('`afx dash` is deprecated. Use `afx workspace` instead.');
    });

  dashCmd
    .command('start')
    .description('(deprecated) Use "afx workspace start" instead')
    .option('--no-browser', 'Skip opening browser after start')
    .action(async (options) => {
      try {
        await start({
          noBrowser: !options.browser,
        });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  dashCmd
    .command('stop')
    .description('(deprecated) Use "afx workspace stop" instead')
    .action(async () => {
      try {
        await stop();
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Architect command - start Claude session with architect role in current terminal
  program
    .command('architect [args...]')
    .description('Start an architect Claude session in the current terminal')
    .action(async (args: string[]) => {
      const { architect } = await import('./commands/architect.js');
      try {
        await architect({ args });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Status command
  program
    .command('status')
    .description('Show status of all agents')
    .option('--json', 'Output machine-readable JSON (builders carry spawnedByArchitect)')
    .option('--architect <name>', 'Only show builders spawned by this architect')
    .option('--mine', 'Only show builders spawned by the current architect (CODEV_ARCHITECT_NAME)')
    .option('--activity', "Also show each builder's last transcript lines, API-error flag and running test/review processes (slower)")
    .action(async (options) => {
      const { status } = await import('./commands/status.js');
      try {
        await status({
          json: options.json,
          architect: options.architect,
          mine: options.mine,
          activity: options.activity,
        });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Whoami command (Spec 1134) — report this terminal's agent identity
  program
    .command('whoami')
    .description("Report this terminal's agent identity (workspace, type, name)")
    .option('--json', 'Output machine-readable JSON')
    .action(async (options) => {
      const { whoami } = await import('./commands/whoami.js');
      try {
        await whoami({ json: options.json });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Spec 2410 (R4.6): the person asks, once, for Codex agents to show their conversation.
  program
    .command('codex-view')
    .description("Let Codex agents show their conversation: run Codex once with Codev's reporter, trust its hooks there, and quit")
    .option('--off', "Stop giving Codex agents Codev's reporter (for this Codex home)")
    .allowExcessArguments(false)
    .action(async (options: { off?: boolean }) => {
      const { codexView } = await import('./commands/codex-view.js');
      process.exitCode = await codexView({ off: options.off });
    });

  // Spec 2296: the Machine Manager's way to reach the person.
  program
    .command('notify [text]')
    .description('Notify the person, on the Tower pages they have open (for the Machine Manager, and the person from a plain shell)')
    .option('--item <code>', 'The Attention item it is about, by its code; pressing the notification opens it')
    .option('--file <path>', 'Read the text from a file (it never passes through a shell)')
    .option('--status', 'Show the browsers with notifications on, what became of the last notifications, and how many more may be sent')
    .option('--json', "Print one JSON object: Tower's answer, or { \"error\": ... }")
    // Words without quotes would be sent as the first one alone.
    .allowExcessArguments(false)
    .action(async (text: string | undefined, options: { item?: string; file?: string; status?: boolean; json?: boolean }) => {
      const { notify } = await import('./commands/notify.js');
      await notify({ ...options, text });
    });

  // Spec 2178: what this workspace can start a builder or an architect on.
  program
    .command('profiles')
    .description('List the launch profiles this workspace can start a builder or an architect on')
    .option('--json', 'Output machine-readable JSON')
    .action(async (options) => {
      const { profiles } = await import('./commands/profiles.js');
      try {
        await profiles({ json: options.json });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Attach command
  program
    .command('attach')
    .description('Attach to a running builder terminal')
    .option('-p, --project <id>', 'Builder ID / project ID to attach to')
    .option('-i, --issue <id>', 'Issue number or tracker key (for bugfix builders)')
    .option('-b, --browser', 'Open in browser')
    .action(async (options) => {
      const { attach } = await import('./commands/attach.js');
      try {
        const issue = options.issue ? parseIssueArg(options.issue) : undefined;
        if (options.issue && issue === undefined) {
          logger.error(`Invalid issue identifier: ${options.issue}`);
          process.exit(1);
        }
        await attach({
          project: options.project,
          issue,
          browser: options.browser,
        });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Machine Manager commands (Spec 2041) — the machine-scope agent Tower runs
  const managerCmd = program
    .command('manager')
    .description("The Machine Manager, this machine's own agent: start, stop, restart, status, attach");

  /** Run one `afx manager` command: a failure is printed and exits non-zero. */
  const runManager = async (run: (manager: typeof import('./commands/manager.js')) => Promise<void>): Promise<void> => {
    const manager = await import('./commands/manager.js');
    try {
      await run(manager);
    } catch (error) {
      logger.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
  };
  const managerPort = (options: { port?: string }): number | undefined => portOption(options.port);

  for (const action of ['start', 'stop', 'restart'] as const) {
    const what = {
      start: 'Start the Machine Manager (for this Tower session, even when the config turns it off)',
      stop: 'Stop the Machine Manager until it is started again or Tower next starts',
      restart: 'Stop the Machine Manager and start it again',
    }[action];
    const command = managerCmd
      .command(action)
      .description(what)
      .option('-p, --port <port>', TOWER_PORT_HELP);
    // Issue #2252: the way on when its conversation is held by another process.
    if (action !== 'stop') {
      command.option('--new-conversation', 'Start it in a new conversation instead of resuming the recorded one, which stays on disk');
    }
    command.action((options) => runManager((manager) => manager.managerControl(action, {
      port: managerPort(options),
      ...(options.newConversation ? { newConversation: true } : {}),
    })));
  }

  managerCmd
    .command('status')
    .description("Show the Machine Manager's state: starting, running, not ready, stopped, off or failed")
    .option('--json', 'Output the state as JSON')
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action((options) => runManager((manager) => manager.managerStatus({ json: options.json, port: managerPort(options) })));

  managerCmd
    .command('attach')
    .description("Attach this terminal to the Machine Manager's terminal (detach with Ctrl-\\; it keeps running)")
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action((options) => runManager((manager) => manager.managerAttach({ port: managerPort(options) })));

  // Machine status (Spec 2041) — how the machine stands, for the Machine Manager and the person —
  // and the reads of this Tower or another of mine (Spec 2125 section 7; --all-towers, Issue #2451).
  type MachineCliOptions = { tower?: string; allTowers?: boolean; workspace?: string; json?: boolean; port?: string };
  const withMachineOptions = (command: Command, json: string): Command =>
    command
      .option('--tower <tower>', 'Read another of your Towers, by its name, through Codev Cloud (it needs a grant there to read)')
      .option('--all-towers', 'Read this Tower and every other Tower on your Codev Cloud account, with an outcome for each (cannot be combined with --tower)')
      .option('--workspace <name>', 'Only the workspace with this name, on the Tower read')
      .option('--json', json)
      .option('-p, --port <port>', TOWER_PORT_HELP);
  /** Run one `afx machine` command: its exit code is the command's, and a failure is printed (as `{"error": …}` under `--json`) and exits non-zero. */
  const runMachine = async (
    run: (machine: typeof import('./commands/machine.js')) => Promise<number>,
    json = false,
  ): Promise<void> => {
    const machine = await import('./commands/machine.js');
    let code: number;
    try {
      code = await run(machine);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (json) {
        const { printJsonError } = await import('./utils/json-output.js');
        printJsonError(message);
        return;
      }
      logger.error(message);
      process.exit(1);
    }
    // exitCode, not exit(): what was printed is flushed first.
    if (code !== 0) process.exitCode = code;
  };
  /**
   * The options as given: the parent `machine` parses the options it declares wherever they stand,
   * so a subcommand reads them merged with its own.
   */
  const machineReadOptions = (options: MachineCliOptions) => ({
    ...(options.tower === undefined ? {} : { tower: options.tower }),
    ...(options.allTowers ? { allTowers: true } : {}),
    ...(options.workspace === undefined ? {} : { workspace: options.workspace }),
    json: options.json,
    port: portOption(options.port),
  });
  const machineCmd = withMachineOptions(
    program
      .command('machine')
      .description(
        'Show how this machine stands: load, memory, disk, workspaces, harnesses and the Machine Manager; ' +
          'with --tower, another of your Towers; with --all-towers, every Tower on your account',
      )
      // `afx machine agent` (a typo) is refused rather than read as `afx machine`.
      .allowExcessArguments(false),
    'Output the machine status as JSON (with --tower or --workspace, the machine read; with --all-towers, every Tower with its outcome)',
  ).action((options: MachineCliOptions) =>
    runMachine((machine) => machine.machineStatus(machineReadOptions(options)), options.json === true),
  );
  withMachineOptions(
    machineCmd.command('agents').description("Each workspace's architects and builders, and the builders waiting at a gate first"),
    'Output the agents read as JSON',
  ).action((_options: MachineCliOptions, command: Command) => {
    const opts = command.optsWithGlobals<MachineCliOptions>();
    return runMachine((machine) => machine.machineAgents(machineReadOptions(opts)), opts.json === true);
  });
  // Issue #2452: machine-wide, so no --workspace; the parent's, given anyway, is refused.
  machineCmd
    .command('quota')
    .description("Each harness's quota shares (Claude, Codex, Gemini), as Tower's quota readers last found them; asking lets a due reading start")
    .option('--tower <tower>', 'Read another of your Towers, by its name, through Codev Cloud (it needs a grant there to read)')
    .option('--all-towers', 'Read this Tower and every other Tower on your Codev Cloud account, with an outcome for each (cannot be combined with --tower)')
    .option('--json', 'Output the quota read as JSON')
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action((_options: MachineCliOptions, command: Command) => {
      const opts = command.optsWithGlobals<MachineCliOptions>();
      return runMachine(async (machine) => {
        const options = machineReadOptions(opts);
        if (options.workspace !== undefined) throw new Error("afx machine quota is the machine's: it takes no --workspace");
        return machine.machineQuota(options);
      }, opts.json === true);
    });
  withMachineOptions(
    machineCmd
      .command('attention')
      .alias('decisions')
      .description("What waits on you: each workspace's Attention items, their questions and your word"),
    'Output the Attention read as JSON',
  ).action((_options: MachineCliOptions, command: Command) => {
    const opts = command.optsWithGlobals<MachineCliOptions>();
    return runMachine((machine) => machine.machineDecisions(machineReadOptions(opts)), opts.json === true);
  });

  // Dev command — start/stop a builder's dev server (#689)
  program
    .command('dev [builder-id]')
    .description('Start the dev server for a builder worktree (or --stop)')
    .option('--stop', 'Stop the currently running dev PTY')
    .action(async (builderId, options) => {
      const { dev } = await import('./commands/dev.js');
      try {
        await dev({ builderId, stop: options.stop });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Setup command — run worktree.postSpawn for an existing builder (#689)
  program
    .command('setup [builder-id]')
    .description('Run worktree.postSpawn against an existing builder (e.g. after a lockfile change)')
    .action(async (builderId) => {
      const { setup } = await import('./commands/setup.js');
      try {
        await setup({ builderId });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Spawn command
  const spawnCmd = program
    .command('spawn')
    .description('Spawn a new builder')
    .argument('[identifier]', 'Issue identifier (positional, e.g. 315 or ENG-123)')
    .option('--protocol <name>', 'Protocol to use (spir, aspir, air, bugfix, pir, maintain, experiment)')
    .option('--task <text>', 'Spawn builder with a task description')
    .option('--shell', 'Spawn a bare Claude session')
    .option('--worktree', 'Spawn worktree session')
    .option('--files <files>', 'Context files (comma-separated)')
    .option('--no-comment', 'Skip commenting on issue')
    .option('--force', 'Skip safety checks (dirty worktree, collision detection)')
    .option('--soft', 'Use soft mode (AI follows protocol, you verify compliance)')
    .option('--strict', 'Use strict mode (porch orchestrates)')
    .option('--resume', 'Resume builder in existing worktree (skip worktree creation)')
    .option('--branch <name>', 'Use existing remote branch instead of creating a new one')
    .option('--remote <name>', 'Specify which remote to fetch the branch from (for fork PRs)')
    .option('--no-role', 'Skip loading role prompt')
    .option('--max-load <n>', 'Refuse (exit 75) while the one-minute load average is at or above N; creates nothing')
    .option('--wait <seconds>', 'With --max-load: re-check every 15s for up to this long before refusing')
    .option('--profile <name>', "Run the builder on this profile (recorded in its worktree; with --resume, choose again); 'default' for the workspace's shell.builder")
    .option('--cmd <command>', 'Run the builder on a one-off command (with --harness and --a-human-explicitly-approved-this)')
    .option('--harness <name>', 'The harness that drives --cmd')
    .option('--a-human-explicitly-approved-this', "A person named this choice (needed for a one-off, or a profile marked \"choose\": \"person\")");

  // Catch removed flags with helpful migration messages
  spawnCmd.hook('preAction', (_thisCmd, actionCmd) => {
    const rawArgs = actionCmd.args || [];
    const allArgs = process.argv.slice(2);
    for (const arg of allArgs) {
      if (arg === '-p' || arg === '--project') {
        logger.error(`"${arg}" has been removed. Use a positional argument instead:\n  afx spawn 315 --protocol spir`);
        process.exit(1);
      }
      if (arg === '-i' || arg === '--issue') {
        logger.error(`"${arg}" has been removed. Use a positional argument instead:\n  afx spawn 315 --protocol bugfix`);
        process.exit(1);
      }
    }
  });

  spawnCmd.action(async (numberArg: string | undefined, options: Record<string, unknown>) => {
      const { spawn } = await import('./commands/spawn.js');
      try {
        // #1950: before anything is created — no branch, no worktree, no registry row.
        if (options.maxLoad !== undefined || options.wait !== undefined) {
          const { checkLoad } = await import('./utils/load-gate.js');
          const verdict = await checkLoad(options.maxLoad as string | undefined, options.wait as string | undefined);
          if (!verdict.ok) {
            logger.error(verdict.message);
            process.exit(verdict.exitCode);
          }
        }
        const files = options.files ? (options.files as string).split(',').map((f: string) => f.trim()) : undefined;
        let issueNumber: number | string | undefined;
        if (numberArg) {
          // A number, or a tracker key (Jira/Linear `ENG-123`), canonicalized to
          // upper case so the worktree, branch and porch state share one spelling.
          issueNumber = parseIssueArg(numberArg);
          if (issueNumber === undefined) {
            logger.error(`Invalid issue identifier: ${numberArg}`);
            process.exit(1);
          }
        }
        const amends = options.amends ? parseInt(options.amends as string, 10) : undefined;
        await spawn({
          issueNumber,
          protocol: options.protocol as string | undefined,
          task: options.task as string | undefined,
          shell: options.shell as boolean | undefined,
          worktree: options.worktree as boolean | undefined,
          amends,
          files,
          noComment: !(options.comment as boolean),
          force: options.force as boolean | undefined,
          soft: options.soft as boolean | undefined,
          strict: options.strict as boolean | undefined,
          resume: options.resume as boolean | undefined,
          branch: options.branch as string | undefined,
          remote: options.remote as string | undefined,
          noRole: !(options.role as boolean),
          profile: options.profile as string | undefined,
          cmd: options.cmd as string | undefined,
          harness: options.harness as string | undefined,
          approved: options.aHumanExplicitlyApprovedThis as boolean | undefined,
          // Spec 2178 (R2): the global --builder-cmd is a program option, read from program.opts().
          builderCmd: program.opts().builderCmd as string | undefined,
        });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Shell command
  program
    .command('shell')
    .description('Spawn a utility shell terminal')
    .option('-n, --name <name>', 'Name for the shell terminal')
    .action(async (options) => {
      const { shell } = await import('./commands/shell.js');
      try {
        await shell({ name: options.name });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Open command
  program
    .command('open <file>')
    .description('Open file annotation viewer')
    .action(async (file) => {
      const { open } = await import('./commands/open.js');
      try {
        await open({ file });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Rename command (Spec 468)
  program
    .command('rename <name>')
    .description('Rename the current shell session')
    .action(async (name) => {
      const { rename } = await import('./commands/rename.js');
      try {
        await rename({ name });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Cleanup command (Spec 1448): removes a finished builder's worktree and local branch, for every
  // protocol, only when its PR is merged, nothing would be lost, nothing uses it and no hold is
  // set. Exit codes: 0 done, 1 kept by that rule (each reason printed), 2 the command failed.
  program
    .command('cleanup')
    .description('Remove a finished builder\'s worktree and local branch (kept, with every reason named, unless its PR is merged, nothing would be lost, nothing uses it and no hold is set)')
    .option('-p, --project <id>', 'Builder ID, or a worktree directory under .builders/, to clean up')
    .option('-i, --issue <id>', 'Cleanup bugfix builder for an issue (number or tracker key)')
    .option('-t, --task <id>', 'Cleanup task builder (e.g., task-bEPd)')
    .option('-f, --force', 'Waive the merged-PR requirement only (never uncommitted work, a running process, an integration path or a hold)')
    .option('--keep-worktree', 'Stop the session and remove the registry row, leaving the worktree and branches as they are')
    .option('--keep-ignored', 'No longer needed: keep-list files are always copied out before removal')
    .action(async (options) => {
      const { cleanup } = await import('./commands/cleanup.js');
      try {
        const issue = options.issue ? parseIssueArg(options.issue) : undefined;
        if (options.issue && issue === undefined) {
          logger.error(`Invalid issue identifier: ${options.issue}`);
          process.exitCode = 2;
          return;
        }
        const specifiedCount = [options.project, issue, options.task].filter(Boolean).length;
        if (specifiedCount === 0) {
          logger.error('Must specify one of --project (-p), --issue (-i), or --task (-t)');
          process.exitCode = 2;
          return;
        }
        if (specifiedCount > 1) {
          logger.error('--project, --issue, and --task are mutually exclusive');
          process.exitCode = 2;
          return;
        }
        // exitCode, not exit(): buffered output (the reasons a worktree was kept) is flushed first.
        process.exitCode = await cleanup({
          project: options.project,
          issue,
          task: options.task,
          force: options.force === true,
          keepIgnored: options.keepIgnored === true,
          keepWorktree: options.keepWorktree === true,
        });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 2;
      }
    });

  // Hold / unhold (Spec 1448): a recorded "this worktree is in use", which afx cleanup honours.
  // Exit codes: 0 done, 1 refused by the hold rules, 2 the command failed.
  program
    .command('hold <target>')
    .description('Hold a builder worktree: afx cleanup keeps it until the hold is lifted (a git worktree lock)')
    .option('--reason <text>', 'Required: why the worktree is in use (1-200 characters, one line)')
    .action(async (target: string, options: { reason?: string }) => {
      const { hold } = await import('./commands/hold.js');
      try {
        // A missing reason is refused by hold() like any invalid one (exit 2, naming the flag).
        process.exitCode = await hold({ target, reason: options.reason ?? '' });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 2;
      }
    });

  program
    .command('unhold <target>')
    .description('Lift a hold you set (another\'s, or a lock set outside Codev, needs a human\'s explicit decision)')
    .option('--a-human-explicitly-approved-this', "Lift a hold someone else set, or a lock set outside Codev, on a human's explicit decision")
    .action(async (target: string, options: { aHumanExplicitlyApprovedThis?: boolean }) => {
      const { unhold } = await import('./commands/hold.js');
      try {
        process.exitCode = await unhold({ target, humanApproved: options.aHumanExplicitlyApprovedThis === true });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 2;
      }
    });

  // Send command
  program
    .command('send [builder] [message]')
    .description('Send instructions to a running builder')
    .option('--all', 'Send to all builders')
    .option('--file <path>', 'Include file content in message')
    .option('--interrupt', 'Send Ctrl+C first (Esc at a permission prompt or a question); refused when the target shows a panel or dialog instead of its input box')
    .option('--force', 'With --interrupt, to an app whose screen Tower cannot read: write without looking')
    .option('--raw', 'Skip structured message formatting')
    .option('--no-enter', 'Do not send Enter after message')
    .option('--delay <seconds>', 'Deliver after N seconds (persisted; survives a Tower restart, except a delayed --interrupt ^C nudge)')
    .option('--message-file <path>', 'Read the message body from a file (never passes through a shell)')
    .option('--exit-code', 'Exit by outcome: 0 delivered/scheduled, 1 failed/refused, 3 held, 4 delivered but unverified')
    .option('--retry <n>', 'Resend up to N times in total, only when the request provably never reached Tower')
    .option('--json', 'Print one JSON object: the outcome, its reason code, the message id and the recipient (with --all, one per builder)')
    .action(async (builder, message, options) => {
      const { send, SEND_EXIT_CODES } = await import('./commands/send.js');
      const { printJsonError } = await import('./utils/json-output.js');
      /** A send that cannot be made: under --json, `{ "error": … }` (Issue #2263). */
      const refuse = (why: string): void => {
        if (options.json) {
          printJsonError(why);
          return;
        }
        logger.error(why);
        process.exit(1);
      };
      try {
        let retry: number | undefined;
        if (options.retry !== undefined) {
          retry = Number(options.retry);
          if (!Number.isInteger(retry) || retry < 0) {
            refuse(`--retry '${options.retry}': must be a non-negative integer`);
            return;
          }
        }
        // Spec 1307: validated here AND server-side. A bad value does not
        // degrade the send — it silently changes when (or whether) the message
        // arrives. NaN in particular yields a timer that fires immediately,
        // turning a delayed send into an immediate one with no error.
        let delay: number | undefined;
        if (options.delay !== undefined) {
          // Bound imported rather than repeated: a second hardcoded ceiling
          // drifts from the server's, and the two disagreeing means the CLI
          // accepts a value Tower then rejects.
          const { validateDelaySeconds } = await import('./servers/delayed-send.js');
          const parsed = Number(options.delay);
          const delayError = validateDelaySeconds(parsed);
          if (delayError) {
            // Echo what the USER typed, not the parse result. `--delay abc`
            // becoming "got 'NaN'" tells them about an intermediate value they
            // never entered and cannot search for.
            refuse(`--delay '${options.delay}': ${delayError.replace(/, got .*$/, '')}`);
            return;
          }
          delay = parsed;
        }
        const outcome = await send({
          builder,
          message,
          all: options.all,
          file: options.file,
          messageFile: options.messageFile,
          interrupt: options.interrupt,
          force: options.force,
          raw: options.raw,
          noEnter: !options.enter,
          delay,
          retry,
          json: options.json === true,
        });
        // #1950: opt-in only. Without the flag a held message exits 0, as it always has —
        // callers chain `afx send … && …`, and a held message read as a failure gets resent.
        if (options.exitCode) process.exitCode = SEND_EXIT_CODES[outcome];
        // Issue #2263: one failed send exits 1 under --json, as it does without it; --all does not.
        else if (options.json && !options.all && outcome === 'failed') process.exitCode = 1;
      } catch (error) {
        refuse(error instanceof Error ? error.message : String(error));
      }
    });

  // Interrupt command (Spec 1273) — ESC into a builder's PTY
  program
    .command('interrupt [builder]')
    .description('Interrupt a builder mid-turn (sends ESC to end the running turn)')
    .option('--no-enter', 'Send ESC alone, without the trailing Enter')
    .option('--force', 'Send even when the builder shows a dialog only a person answers, where ESC answers it for them')
    .action(async (builder, options) => {
      const { interrupt } = await import('./commands/interrupt.js');
      try {
        await interrupt({ builder, noEnter: !options.enter, force: options.force });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Refresh command (Spec 1273; renamed from `reset` by #1489) —
  // save-state → /clear → re-orient.
  //
  // Registered TWICE, canonical name first so `--help` leads with it. Commander's
  // `.alias()` would hide which spelling the caller typed, and the deprecated
  // spelling has to announce itself — so the alias is its own registration over
  // the same builder.
  const registerRefresh = (name: string, description: string, deprecated: boolean) => {
    program
      .command(`${name} [builder]`)
      .description(description)
      .option('--note <text>', 'Extra context to append to the re-orientation')
      .option('--file <path>', 'Append file content to the re-orientation (48KB max)')
      .option('--dry-run', 'Print what would be sent; write nothing to the builder')
      .option('--interrupt-first', 'Send ESC before the save request (for a builder wedged mid-turn)')
      .option('--force', 'Send its ESCs even when the builder shows a dialog only a person answers')
      .option('--mode <mode>', 'Override the builder mode (strict|soft) if it cannot be detected')
      .option('--timeout <seconds>', 'How long to wait for the save-state receipt')
      .option('--min-bytes <n>', 'Minimum state-file size to accept as substantive')
      .option('--quiet-window <ms>', 'Terminal silence that counts as turn-ended')
      .action(async (builder, options) => {
        const { refresh, warnResetAlias } = await import('./commands/reset.js');
        if (deprecated) warnResetAlias();
        try {
          if (options.mode && options.mode !== 'strict' && options.mode !== 'soft') {
            logger.error(`--mode must be 'strict' or 'soft', got '${options.mode}'`);
            process.exit(1);
          }
          // Every one of these tunes a SAFETY GATE, so a bad value does not
          // degrade the run — it disables a protection while still reporting
          // success. `--quiet-window -1` makes the quiescence check pass
          // instantly (R4 gone), `--min-bytes -1` accepts any state file however
          // empty (R2's substance floor gone), and a non-numeric `--timeout`
          // yields NaN, whose comparisons are all false, so the receipt wait
          // never expires and the command hangs. Reject at the boundary.
          const positiveInt = (raw: string | undefined, flag: string): number | undefined => {
            if (raw === undefined) return undefined;
            const parsed = Number(raw);
            if (!Number.isInteger(parsed) || parsed <= 0) {
              logger.error(`${flag} must be a positive integer, got '${raw}'`);
              process.exit(1);
            }
            return parsed;
          };
          await refresh({
            builder,
            note: options.note,
            file: options.file,
            dryRun: options.dryRun,
            interruptFirst: options.interruptFirst,
            force: options.force,
            mode: options.mode,
            timeout: positiveInt(options.timeout, '--timeout'),
            minBytes: positiveInt(options.minBytes, '--min-bytes'),
            quietWindow: positiveInt(options.quietWindow, '--quiet-window'),
          });
        } catch (error) {
          logger.error(error instanceof Error ? error.message : String(error));
          process.exit(1);
        }
      });
  };

  registerRefresh(
    'refresh',
    'Refresh a builder\'s context: save working state, clear, then re-orient',
    false,
  );
  registerRefresh(
    'reset',
    '[deprecated] Alias for \'afx refresh\'; will be removed in a future release',
    true,
  );

  // Self-refresh — a builder refreshing its OWN context (Spec 1470).
  //
  // No positional argument, deliberately: with nothing to pass there is nothing
  // to point at another session, so "cannot target another builder" holds by
  // construction rather than by a validation rule. Identity comes from the
  // worktree via the #1094 anti-spoofing resolver.
  program
    .command('self-refresh')
    .description('Refresh THIS builder\'s own context: verify your saved state, clear, re-orient')
    // Commander ALLOWS excess arguments by default, so without this
    // `afx self-refresh <some-builder>` would be accepted and silently ignored.
    // The safety property would still hold — identity comes from the worktree,
    // so the argument could not retarget anything — but the command would appear
    // to accept a target it does not honour, which is worse than refusing: it
    // invites the belief that targeting works.
    .allowExcessArguments(false)
    .option('--begin', 'Issue the challenge and print what to save (step 1 of 2)')
    .option('--boundary <id>', 'Protocol boundary this refresh is for (e.g. enter:review)')
    .option('--note <text>', 'Addendum appended to the re-orientation')
    .option('--dry-run', 'Verify and assemble, but send nothing and clear nothing')
    .option('--allow-dirty', 'Proceed despite uncommitted tracked changes')
    .option('--mode <mode>', 'Override the builder mode (strict|soft) if it cannot be detected')
    .option('--min-bytes <n>', 'Minimum state-file size to accept as substantive')
    .option('--delay <seconds>', 'Seconds Tower holds the re-entry before delivering it')
    .option('--stability-window <ms>', 'How long the state file must be unchanged')
    .option('--challenge-max-age <ms>', 'Reject a challenge older than this')
    .action(async options => {
      const { selfRefresh } = await import('./commands/self-refresh.js');
      try {
        if (options.mode && options.mode !== 'strict' && options.mode !== 'soft') {
          logger.error(`--mode must be 'strict' or 'soft', got '${options.mode}'`);
          process.exit(1);
        }
        await selfRefresh({
          begin: options.begin,
          boundary: options.boundary,
          note: options.note,
          dryRun: options.dryRun,
          allowDirty: options.allowDirty,
          mode: options.mode,
          minBytes: options.minBytes,
          delay: options.delay,
          stabilityWindow: options.stabilityWindow,
          challengeMaxAge: options.challengeMaxAge,
        });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Bench command - consultation benchmarking
  program
    .command('bench')
    .description('Run consultation benchmarks across engines')
    .option('-i, --iterations <n>', 'Number of benchmark iterations (default: 1)', '1')
    .option('-s, --sequential', 'Run engines sequentially instead of in parallel')
    .option('--prompt <text>', 'Custom consultation prompt')
    .option('--timeout <seconds>', 'Per-engine timeout in seconds (default: 300)')
    .action(async (options) => {
      const { bench, DEFAULT_PROMPT, DEFAULT_TIMEOUT } = await import('./commands/bench.js');
      try {
        const iterations = parseInt(options.iterations, 10);
        const timeout = options.timeout ? parseInt(options.timeout, 10) : DEFAULT_TIMEOUT;
        if (isNaN(iterations) || iterations < 1) {
          logger.error('--iterations must be a positive integer');
          process.exit(1);
        }
        if (isNaN(timeout) || timeout < 1) {
          logger.error('--timeout must be a positive integer');
          process.exit(1);
        }
        await bench({
          iterations,
          sequential: !!options.sequential,
          prompt: options.prompt || DEFAULT_PROMPT,
          timeout,
        });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Database commands
  const dbCmd = program
    .command('db')
    .description('Database debugging and maintenance');

  dbCmd
    .command('dump')
    .description('Export all tables to JSON')
    .option('--global', 'Dump global.db')
    .action(async (options) => {
      const { dbDump } = await import('./commands/db.js');
      try {
        dbDump({ global: options.global });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  dbCmd
    .command('query <sql>')
    .description('Run a SELECT query')
    .option('--global', 'Query global.db')
    .action(async (sql, options) => {
      const { dbQuery } = await import('./commands/db.js');
      try {
        dbQuery(sql, { global: options.global });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  dbCmd
    .command('reset')
    .description('Delete database and start fresh')
    .option('--global', 'Reset global.db')
    .option('--force', 'Skip confirmation')
    .action(async (options) => {
      const { dbReset } = await import('./commands/db.js');
      try {
        dbReset({ global: options.global, force: options.force });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  dbCmd
    .command('stats')
    .description('Show database statistics')
    .option('--global', 'Show stats for global.db')
    .action(async (options) => {
      const { dbStats } = await import('./commands/db.js');
      try {
        dbStats({ global: options.global });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Issue #1118: pull a satellite state.db into global.db (missed by the boot one-off)
  dbCmd
    .command('consolidate <state-db-path>')
    .description('Migrate a legacy state.db into global.db (dry-run by default)')
    .option('--apply', 'Apply the migration and rename the source (default: dry-run)')
    .action(async (stateDbPath: string, options: { apply?: boolean }) => {
      const { dbConsolidate } = await import('./commands/db.js');
      try {
        dbConsolidate(stateDbPath, { apply: options.apply });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Cron commands (Spec 399)
  const cronCmd = program
    .command('cron')
    .description('Scheduled workspace tasks');

  cronCmd
    .command('list')
    .description('List configured cron tasks')
    .option('--all', 'Show tasks across all workspaces')
    .option('-w, --workspace <path>', 'Filter by workspace path')
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action(async (options) => {
      const { cronList } = await import('./commands/cron.js');
      try {
        await cronList({
          all: options.all,
          workspace: options.workspace,
          port: portOption(options.port),
        });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  cronCmd
    .command('status <name>')
    .description('Show status and last run info for a task')
    .option('-w, --workspace <path>', 'Workspace path (required if task name is ambiguous)')
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action(async (name, options) => {
      const { cronStatus } = await import('./commands/cron.js');
      try {
        await cronStatus(name, {
          workspace: options.workspace,
          port: portOption(options.port),
        });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  cronCmd
    .command('run <name>')
    .description('Trigger immediate execution of a task')
    .option('-w, --workspace <path>', 'Workspace path (required if task name is ambiguous)')
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action(async (name, options) => {
      const { cronRun } = await import('./commands/cron.js');
      try {
        await cronRun(name, {
          workspace: options.workspace,
          port: portOption(options.port),
        });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  cronCmd
    .command('enable <name>')
    .description('Enable a disabled task')
    .option('-w, --workspace <path>', 'Workspace path (required if task name is ambiguous)')
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action(async (name, options) => {
      const { cronEnable } = await import('./commands/cron.js');
      try {
        await cronEnable(name, {
          workspace: options.workspace,
          port: portOption(options.port),
        });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  cronCmd
    .command('disable <name>')
    .description('Disable a task without deleting')
    .option('-w, --workspace <path>', 'Workspace path (required if task name is ambiguous)')
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action(async (name, options) => {
      const { cronDisable } = await import('./commands/cron.js');
      try {
        await cronDisable(name, {
          workspace: options.workspace,
          port: portOption(options.port),
        });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Peer commands (Spec 1967) — the remote-messaging switch, grants and the list of your Towers
  const peerCmd = program
    .command('peer')
    .description('Messaging between your Towers: the remote-messaging switch, grants and your other Towers');

  /**
   * Run one `afx peer` command: a refusal is printed and exits non-zero. Under `--json` (Issue #2263)
   * a refusal that is still an answer prints its object, and any other prints `{ "error": … }`.
   */
  const runPeer = async (run: (peer: typeof import('./commands/peer.js')) => Promise<void>, json = false): Promise<void> => {
    const peer = await import('./commands/peer.js');
    try {
      await run(peer);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (json) {
        const { printJson, printJsonError } = await import('./utils/json-output.js');
        if (!(error instanceof peer.PeerJsonRefusal)) return printJsonError(message);
        process.stderr.write(`${message}\n`);
        printJson(error.json);
        process.exitCode = 1;
        return;
      }
      logger.error(message);
      process.exit(1);
    }
  };
  const portOf = (options: { port?: string }): number | undefined => portOption(options.port);

  peerCmd
    .command('on')
    .description('Turn remote messaging on for this Tower (human only)')
    .option('--a-human-explicitly-approved-this', 'A human is turning remote messaging on')
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action((options) =>
      runPeer((peer) => peer.peerOn({ humanApproved: options.aHumanExplicitlyApprovedThis === true, port: portOf(options) })),
    );

  peerCmd
    .command('off')
    .description('Turn remote messaging off: this Tower sends nothing to other Towers and accepts nothing')
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action((options) => runPeer((peer) => peer.peerOff({ port: portOf(options) })));

  peerCmd
    .command('list')
    .description('List your other Towers: online or not, and what each may message here')
    .option('--json', "Print one JSON object: the switch, each Tower with its grants, and whether this Tower can reach its architects")
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action((options) => runPeer((peer) => peer.peerList({ port: portOf(options), json: options.json === true }), options.json === true));

  peerCmd
    .command('grants [tower]')
    .description("List this Tower's grants, or one Tower's")
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action((tower, options) => runPeer((peer) => peer.peerGrants({ tower, port: portOf(options) })));

  peerCmd
    .command('grant [tower] [addresses...]')
    .description(
      "Let another of your Towers, or the account's coordinator (--coordinator), message recipients here or read " +
        'this Tower (human only): addresses such as codev:architect:local or codev:architect (the front door), ' +
        'manager (the Machine Manager), --workspace <name>, --architects or --all; --read, --read-decisions',
    )
    .option('--coordinator', "The account's coordinator: whichever of your Towers holds the role when a request arrives")
    .option('--workspace <name>', 'Every architect in this workspace')
    .option('--architects', 'Every architect in every workspace on this Tower')
    .option('--all', 'Everything on this Tower: every architect and builder')
    .option('--read', "Read this Tower's machine, agents and quota shares (afx machine --tower, afx machine agents --tower, afx machine quota --tower)")
    .option('--read-decisions', "Read this Tower's Attention items and your answers on them (afx machine attention --tower)")
    .option('--deliver', 'Deliver its messages directly (the default)')
    .option('--hold', 'Hold its messages for release by a human (afx inbox release)')
    .option('--a-human-explicitly-approved-this', 'A human is adding this grant')
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action((tower, addresses, options) =>
      runPeer((peer) =>
        peer.peerGrant({
          ...peer.subjectFromWords(tower, addresses, options.coordinator === true),
          workspace: options.workspace,
          architects: options.architects === true,
          all: options.all === true,
          read: options.read === true,
          readDecisions: options.readDecisions === true,
          deliver: options.deliver === true,
          hold: options.hold === true,
          humanApproved: options.aHumanExplicitlyApprovedThis === true,
          port: portOf(options),
        }),
      ),
    );

  peerCmd
    .command('revoke [tower] [addresses...]')
    .description("Remove grants for a Tower or the account's coordinator (--coordinator): those named, or all of them when none are")
    .option('--coordinator', "The account's coordinator's grants")
    .option('--workspace <name>', 'The grant of every architect in this workspace')
    .option('--architects', 'The grant of every architect on this Tower')
    .option('--all', 'The grant of everything on this Tower')
    .option('--read', 'The grant to read machine, agents and quota shares')
    .option('--read-decisions', 'The grant to read the Attention items and your answers on them')
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action((tower, addresses, options) =>
      runPeer((peer) =>
        peer.peerRevoke({
          ...peer.subjectFromWords(tower, addresses, options.coordinator === true),
          workspace: options.workspace,
          architects: options.architects === true,
          all: options.all === true,
          read: options.read === true,
          readDecisions: options.readDecisions === true,
          port: portOf(options),
        }),
      ),
    );

  peerCmd
    .command('limits')
    .description('Show the limits this Tower enforces on messages from other Towers')
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action((options) => runPeer((peer) => peer.peerLimits({ port: portOf(options) })));

  peerCmd
    .command('show <tower>')
    .description('Ask another of your Towers what runs there that this Tower may message, as addresses')
    .option('--json', "Print one JSON object: the addresses, what this Tower may read there, and whether it can reach that Tower's architects")
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action((tower, options) =>
      runPeer((peer) => peer.peerShow({ tower, port: portOf(options), json: options.json === true }), options.json === true),
    );

  peerCmd
    .command('log')
    .description('Show the record of cross-Tower attempts, in and out, with outcomes (never a body)')
    .option('--peer <tower>', 'Only the attempts to and from this Tower')
    .option('-n, --limit <count>', 'How many rows to show, newest first (default: 50)')
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action((options) =>
      runPeer((peer) =>
        peer.peerLog({ tower: options.peer, limit: options.limit === undefined ? undefined : Number(options.limit), port: portOf(options) }),
      ),
    );

  // Spec 2125: the account's coordinator on this Tower
  const coordinatorCmd = peerCmd
    .command('coordinator')
    .description("The account's coordinator: who it is, what it may do here and why, and how to turn it off or back on")
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action((options) => runPeer((peer) => peer.peerCoordinator({ port: portOf(options) })));

  coordinatorCmd
    .command('allow')
    .description("Turn your account's coordinator back on here: it may message every architect and the Machine Manager here and read this Tower (a person's; asks to confirm)")
    .option('--a-human-explicitly-approved-this', "A person is turning the account's coordinator back on (needed off a terminal)")
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action((options) =>
      runPeer((peer) =>
        peer.peerCoordinatorAllow({ humanApproved: options.aHumanExplicitlyApprovedThis === true, port: portOf(options) }),
      ),
    );

  coordinatorCmd
    .command('deny')
    .description("Turn your account's coordinator off for this machine, and record the no (anyone may)")
    // Spec 2125 took this flag to record the no. Every no is recorded now; a deny that still
    // passes it must still turn the role off, so it is accepted and changes nothing.
    .addOption(new Option('--a-human-explicitly-approved-this').hideHelp())
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action((options) => runPeer((peer) => peer.peerCoordinatorDeny({ port: portOf(options) })));

  // Inbox commands (Spec 1313) — list/dismiss held (undelivered) mailbox messages
  const inboxCmd = program
    .command('inbox')
    .description('List held messages: waiting for a local agent, held for release, waiting for a peer')
    .option('-w, --workspace <path>', 'Workspace to list held messages for (default: current workspace)')
    .option('--json', 'Print one JSON object: the held messages by group, with id, recipient, reason code and since when (never a body)')
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action(async (options) => {
      const { inboxList } = await import('./commands/inbox.js');
      try {
        await inboxList({
          workspace: options.workspace,
          port: portOption(options.port),
          json: options.json === true,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (options.json) {
          const { printJsonError } = await import('./utils/json-output.js');
          printJsonError(message);
          return;
        }
        logger.error(message);
        process.exit(1);
      }
    });

  inboxCmd
    .command('show <id>')
    .description('Show a single message by id, including its body (metadata + body)')
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action(async (id, options) => {
      const { inboxShow } = await import('./commands/inbox.js');
      try {
        await inboxShow(id, {
          port: portOption(options.port),
        });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  inboxCmd
    .command('release <id>')
    .description('Release a message from another Tower held for release (human only): it is then delivered through the gate')
    .option('--a-human-explicitly-approved-this', 'A human is releasing this message')
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action(async (id, options) => {
      const { inboxRelease } = await import('./commands/inbox.js');
      try {
        await inboxRelease(id, {
          humanApproved: options.aHumanExplicitlyApprovedThis === true,
          port: portOption(options.port),
        });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  inboxCmd
    .command('dismiss <id>')
    .description('Dismiss a held message by id (one waiting for a peer included): it is never delivered or sent')
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action(async (id, options) => {
      const { inboxDismiss } = await import('./commands/inbox.js');
      try {
        await inboxDismiss(id, {
          port: portOption(options.port),
        });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Attention commands (Spec 2209): the file behind the Attention tab (Issue #1840's `afx decisions`,
  // which stays as the same commands under its old name), the owner's questions on an item, and the
  // owner's requests to `main` (Spec 2269).
  const attentionCmd = program
    .command('attention')
    .alias('decisions')
    .description("The Attention tab: its file, the owner's questions on its items and requests to main, with your answers");

  attentionCmd
    .command('init')
    .description('Create the decisions file from its template, which turns on the Attention tab')
    .option('--path <file>', 'File to create, relative to the workspace root (default: dashboard.decisionsFile, else codev/state/pending-decisions.md)')
    .action(async (options) => {
      const { decisionsInit } = await import('./commands/decisions.js');
      try {
        await decisionsInit({ path: options.path });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  attentionCmd
    .command('lint [file]')
    .description('Check items before the hub posts them: exit 0 with nothing to fix, 1 with findings, 2 when the file cannot be read')
    .addHelpText(
      'after',
      [
        '',
        '<file> holds one or more items (### headings), such as an item an architect wrote. Without it,',
        "the open items of the workspace's decisions file are checked. Prints one line per finding,",
        '<file>:<line>: <what is wrong>; <what to write instead>, then <file>: N to fix.',
        '',
        'Words come from codev/resources/decision-words.md (afx attention init writes a starter list).',
        'Links are checked on disk only: this version makes no network requests, so a forge link is',
        'checked for naming a commit, never fetched.',
        '',
        'Post only a clean item: afx attention lint item.md && <post>',
      ].join('\n'),
    )
    .action(async (file: string | undefined) => {
      const { decisionsLint } = await import('./commands/decisions.js');
      try {
        process.exitCode = (await decisionsLint({ file })) === 0 ? 0 : 1;
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(2);
      }
    });

  attentionCmd
    .command('follow')
    .description('Open an architect-owned follow-up in Tracking, and print its id')
    .requiredOption('--title <title>', 'Name the follow-up')
    .requiredOption('--owes <what>', 'What you owe, and to whom')
    .option('--due <time>', 'Time with a zone, e.g. 2026-12-18T17:00:00Z')
    .option('--file <path>', 'Read the first news from a file')
    .action(async (options: { title: string; owes: string; due?: string; file?: string }) => {
      const { attentionFollow } = await import('./commands/attention.js');
      try {
        await attentionFollow(options);
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  attentionCmd
    .command('done <followup-id>')
    .description('End a follow-up you opened; its thread is kept in history')
    .action(async (id: string) => {
      const { attentionDone } = await import('./commands/attention.js');
      try {
        await attentionDone({ id });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  attentionCmd
    .command('answer <id> [number] [answer]')
    .description("Answer the owner's question <number> on an item or request, or post news on your follow-up; run it from an architect's terminal")
    .option('--file <path>', 'Read the answer from a file instead')
    .addHelpText(
      'after',
      [
        '',
        '<id> is an item\'s (web-4) or a request\'s (request.3f9a2c1b). The owner sees the answer under the',
        "question: on the item, or in the request's thread. To ask the owner something back, ask it in the answer.",
        'For your follow-up (followup.3f9a2c1b), give only <id> --file <path>, with no question number. News is appended.',
      ].join('\n'),
    )
    .action(async (id: string, number: string | undefined, answer: string | undefined, options: { file?: string }) => {
      const { attentionAnswer } = await import('./commands/attention.js');
      try {
        await attentionAnswer({ id, number, answer, file: options.file });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  attentionCmd
    .command('show <id>')
    .description("Print an item, request or follow-up's thread, even after it ended; for a closed item, its full text and rulings too")
    .option('--workspace <workspace>', "The workspace it is in, by its name in afx workspace list or its full path (default: this directory's); one stopped or removed is read from its Attention history")
    .action(async (id: string, options: { workspace?: string }) => {
      const { attentionShow } = await import('./commands/attention.js');
      try {
        await attentionShow({ id, workspace: options.workspace });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  attentionCmd
    .command('ice <ids...>')
    .description("Put open items on ice for the owner: parked, not answered, out of every waiting count, until a date or until the owner says")
    .option('--until <date>', 'Bring them back by themselves then: a day (2026-12-22, 00:00 here) or a time with its zone; in the future')
    .option('--a-human-explicitly-approved-this', "The owner said so: putting an item on ice is the owner's decision")
    .addHelpText(
      'after',
      [
        '',
        "Run it in the workspace's directory. All or none: when Tower refuses one item, nothing is put on ice.",
        'Each item\'s architect is told once (ON ICE <id>). An item already on ice is left as it is; to change its',
        'date, bring it back (afx attention unice <id>) and put it on ice again.',
      ].join('\n'),
    )
    .action(async (ids: string[], options: { until?: string; aHumanExplicitlyApprovedThis?: boolean }) => {
      const { attentionIce } = await import('./commands/attention.js');
      try {
        await attentionIce({ ids, until: options.until, approved: options.aHumanExplicitlyApprovedThis });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  attentionCmd
    .command('unice <ids...>')
    .description('Bring items back from ice: they wait on the owner again, and each architect is told (OFF ICE <id>)')
    .action(async (ids: string[]) => {
      const { attentionUnice } = await import('./commands/attention.js');
      try {
        await attentionUnice({ ids });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  attentionCmd
    .command('requests')
    .description("List the owner's open and tracked requests to main, and the architects' follow-ups")
    .action(async () => {
      const { attentionRequests } = await import('./commands/attention.js');
      try {
        await attentionRequests();
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  attentionCmd
    .command('track <id>')
    .description('Track a request for the owner: it leaves their open list until it is answered again, and the Machine Manager follows it')
    .action(async (id: string) => {
      const { attentionTrack } = await import('./commands/attention.js');
      try {
        await attentionTrack({ id });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  attentionCmd
    .command('tracked')
    .description('List tracked requests and architect follow-ups in every running workspace, with their threads')
    .action(async () => {
      const { attentionTracked } = await import('./commands/attention.js');
      try {
        await attentionTracked();
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  attentionCmd
    .command('history')
    .description('List what was decided, closed and ended on the Attention page, newest first, in every workspace on this machine')
    .option('--workspace <name>', 'Only this workspace: a name from afx workspace list, or a path; a removed one too')
    .option('--since <date>', 'Everything since a day (2026-12-01) or a time with its zone (2026-12-01T09:00:00Z); without it, the latest 50')
    .option('--json', 'Write the whole log as one JSON file: every text, ruling, question and answer, and what is still open')
    .addHelpText(
      'after',
      [
        '',
        'Tower keeps every item it has seen in a decisions file, with its full text, each ruling and the line',
        'it was closed with, and every request. Nothing is deleted from it, also when a workspace is removed.',
        'Print one: afx attention show <id> --workspace <name>.',
      ].join('\n'),
    )
    .action(async (options: { workspace?: string; since?: string; json?: boolean }) => {
      const { attentionHistory } = await import('./commands/attention-history.js');
      try {
        await attentionHistory(options);
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Team commands (Spec 587) — deprecated in favor of standalone `team` CLI (Spec 599)
  const teamCmd = program
    .command('team')
    .description('Team interactions and messages (deprecated: use `team` CLI instead)');

  teamCmd
    .command('list')
    .description('List team members from codev/team/people/')
    .action(async () => {
      console.warn('⚠ `afx team` is deprecated. Use `team list` instead.');
      const { teamList } = await import('./commands/team.js');
      try {
        await teamList({ cwd: process.cwd() });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  teamCmd
    .command('message <text>')
    .description('Post a message to the team message log')
    .option('-a, --author <name>', 'Override author (default: auto-detect from gh/git)')
    .action(async (text, options) => {
      console.warn('⚠ `afx team` is deprecated. Use `team message` instead.');
      const { teamMessage } = await import('./commands/team.js');
      try {
        await teamMessage({ text, author: options.author, cwd: process.cwd() });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  teamCmd
    .command('update')
    .description('Post hourly activity summary (used by cron, can run manually)')
    .action(async () => {
      console.warn('⚠ `afx team` is deprecated. Use `team update` instead.');
      const { teamUpdate } = await import('./commands/team-update.js');
      try {
        await teamUpdate({ cwd: process.cwd() });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // IDE command - manage the local web IDE server Tower forwards `/ide/` to (Issue #1668)
  const ideCmd = program
    .command('ide')
    .description('Manage the local web IDE server Tower forwards the /ide/ prefix to');

  ideCmd
    .command('start')
    .description('Ask Tower to spawn the IDE server (found on PATH or in the global node_modules)')
    .option('--server-path <path>', 'Path to the codev-ide-server binary (overrides discovery)')
    .option('-p, --port <port>', 'Port to run on (default: 8200)')
    .action(async (options) => {
      try {
        await ideStart({
          serverPath: options.serverPath,
          port: options.port ? parseInt(options.port, 10) : undefined,
        });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  ideCmd
    .command('stop')
    .description('Ask Tower to stop the IDE server')
    .action(async () => {
      try {
        await ideStop();
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  ideCmd
    .command('status')
    .description('Show the IDE server prefix, port, PID, and liveness')
    .action(async () => {
      try {
        await ideStatus();
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  ideCmd
    .command('install')
    .description('Install the Codev IDE server with npm i -g @cluesmith/codev-ide')
    .action(async () => {
      try {
        await ideInstall();
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Tower command - cross-project dashboard
  const towerCmd = program
    .command('tower')
    .description('Cross-project dashboard showing all agent-farm instances');

  towerCmd
    .command('start')
    .description('Start the tower dashboard and wait for readiness by default')
    .option('-p, --port <port>', 'Port to run on (default: CODEV_TOWER_PORT, else 4100)')
    .option('--wait', 'Deprecated no-op: tower start waits for readiness by default')
    .option('--dry-run-migration', 'Preview the one-time state.db→global.db migration and exit (Issue #1118)')
    .action(async (options) => {
      try {
        await towerStart({
          port: portOption(options.port),
          wait: true,
          dryRunMigration: options.dryRunMigration,
        });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  towerCmd
    .command('stop')
    .description('Stop the tower dashboard')
    .option('-p, --port <port>', 'Port to stop (default: CODEV_TOWER_PORT, else 4100)')
    .option('--force-kill-all-child-processes', 'SIGKILL tower and every child process (builders, shells, everything)')
    .action(async (options) => {
      try {
        await towerStop({
          port: portOption(options.port),
          forceKillAllChildProcesses: options.forceKillAllChildProcesses,
        });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  towerCmd
    .command('log')
    .description('View tower logs')
    .option('-f, --follow', 'Follow log output (tail -f)')
    .option('-n, --lines <lines>', 'Number of lines to show (default: 50)')
    .action(async (options) => {
      try {
        await towerLog({
          follow: options.follow,
          lines: options.lines ? parseInt(options.lines, 10) : undefined,
        });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Issue #1227: reap stranded shellper husks (unregistered + childless + aged).
  towerCmd
    .command('sweep-husks')
    .description('Preview or reap stranded shellper husk processes')
    .option('--apply', 'Actually reap husk shellpers (default: dry-run preview only)')
    .option('-y, --yes', 'Skip --apply confirmation prompt')
    .action(async (options: { apply?: boolean; yes?: boolean }) => {
      try {
        await towerSweepHusks({ apply: options.apply, yes: options.yes });
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Connect/disconnect handlers (shared with hidden backward-compat aliases)
  const connectAction = async (options: {
    reauth?: boolean; claim?: boolean; headless?: boolean; name?: string; service?: string; port?: string;
    denyCoordinator?: boolean;
    retry?: boolean;
  }) => {
    // The exit is outside the try: an exit is not an error to report (a stubbed exit throws).
    let exitCode: number;
    try {
      exitCode = options.retry ? await towerRetry({ port: portOption(options.port) }) : await towerRegister({
        reauth: options.reauth,
        claim: options.claim,
        headless: options.headless,
        name: options.name,
        serviceUrl: options.service,
        port: portOption(options.port),
        denyCoordinator: options.denyCoordinator,
      });
    } catch (error) {
      logger.error(error instanceof Error ? error.message : String(error));
      exitCode = 1;
    }
    process.exit(exitCode);
  };

  const disconnectAction = async (options: { port?: string }) => {
    try {
      await towerDeregister({ port: portOption(options.port) });
      process.exit(0);
    } catch (error) {
      logger.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    }
  };

  const connectOptions = (cmd: Command) => cmd
    // Issue #2193: a registered Tower's way to try its connection now, never a new registration
    .addOption(new Option('--retry', 'Try the cloud connection again now with this Tower\'s registration (no new registration; says when it is not registered)')
      .conflicts(['reauth', 'claim', 'name', 'service', 'headless', 'denyCoordinator']))
    .option('--reauth', 'Update API key without changing tower name')
    .option('--claim', 'Take the name back from a disconnected tower you own, instead of registering as <name>-2')
    // --headless before --no-headless leaves it unset by default: towerRegister then decides
    .option('--headless', 'Sign in with a code entered on any device (the default when no browser can be opened here)')
    .option('--no-headless', 'Sign in through a browser on this machine, even when none seems available')
    .addOption(new Option('--name <name>', 'Tower name to register, instead of being asked').conflicts('reauth'))
    .option('--service <url>', 'CodevOS service URL (default: https://cloud.codevos.ai)')
    .option('-p, --port <port>', 'Tower port to signal after connection (default: CODEV_TOWER_PORT, else 4100)')
    // Spec 2402: connecting gives the account's coordinator its access; this turns it off as the connect is made
    .option('--deny-coordinator', "Turn the account's coordinator off for this machine as it connects (needs Tower running here)");

  const disconnectOptions = (cmd: Command) => cmd
    .option('-p, --port <port>', 'Tower port to signal after disconnection (default: CODEV_TOWER_PORT, else 4100)');

  connectOptions(
    towerCmd
      .command('connect')
      .description('Connect this tower to Codev Cloud for remote access'),
  ).action(connectAction);

  disconnectOptions(
    towerCmd
      .command('disconnect')
      .description('Disconnect this tower from Codev Cloud'),
  ).action(disconnectAction);

  // Hidden backward-compatible aliases (not shown in --help)
  towerCmd.addCommand(
    connectOptions(new Command('register')).action(connectAction),
    { hidden: true },
  );
  towerCmd.addCommand(
    disconnectOptions(new Command('deregister')).action(disconnectAction),
    { hidden: true },
  );

  towerCmd
    .command('status')
    .description('Show tower daemon and cloud connection status')
    .option('-p, --port <port>', TOWER_PORT_HELP)
    .action(async (options) => {
      try {
        await towerStatus(portOption(options.port));
      } catch (error) {
        logger.error(error instanceof Error ? error.message : String(error));
        process.exit(1);
      }
    });

  // Parse with provided args
  await program.parseAsync(['node', 'afx', ...args]);
}
