<#
.SYNOPSIS
  Native Windows check for #2037: the codex lane's Windows sandbox default and its blind-run failure.

.DESCRIPTION
  Run from the root of a clone of cluesmith/codev with builder/pir-2037 checked out and built. The
  clone must sit at a path ending in .builders\pir-2037: step 4 runs an impl review, and consult
  takes builder context (which project, which diff) from that path, the way porch's reviews do.

    git clone https://github.com/cluesmith/codev.git "$HOME\pir-2037-check\.builders\pir-2037"
    cd "$HOME\pir-2037-check\.builders\pir-2037"
    git checkout builder/pir-2037
    pnpm install; pnpm --filter @cluesmith/codev build
    .\scripts\windows\pir-2037-verify.ps1 -Out "$HOME\pir-2037-results"

  Requires: a Codex login (`codex login`) and NO [windows] sandbox selection in your Codex config;
  the script stops if it finds one. Your Codex config files are never edited.

  Each step writes to the -Out folder, which is zipped at the end. Send back the zip. It holds the
  test prompts' outputs and one Codex session file from step 1; no auth file and no environment.

  Steps:
    1. Raw event stream of a rejected run (does a refused command leave a command_execution item?)
    2. `codex sandbox` with and without a Windows selection (the no-selection read is recorded only:
       `codex sandbox` reads there, unlike a review)
    3. The fix: a codex consult reads a file and a write is refused
    4. The failure path: CODEV_CODEX_WINDOWS_SANDBOX=off (test-only), an impl review fails loudly
       with the blind-run message (a non-zero exit alone is not enough)
    5. A user selection wins: the isolation line credits your config
#>
param(
  [Parameter(Mandatory = $true)][string]$Out
)

$ErrorActionPreference = 'Stop'
$repo = (Get-Location).Path
if (-not (Test-Path (Join-Path $repo 'packages\codev\bin\consult.js'))) {
  throw "Run this from the root of the codev clone (packages\codev\bin\consult.js not found)."
}
if ($repo -notmatch '\\\.builders\\pir-2037$') {
  throw "Clone into a path ending in .builders\pir-2037 (see the header): consult takes the impl review's project from it."
}
$consultJs = Join-Path $repo 'packages\codev\bin\consult.js'
$codexJs = Get-ChildItem (Join-Path $repo 'node_modules\.pnpm') -Directory -Filter '@openai+codex@*' |
  Where-Object { $_.Name -notmatch 'sdk' -and $_.Name -notmatch '-win32-' } |
  ForEach-Object { Join-Path $_.FullName 'node_modules\@openai\codex\bin\codex.js' } |
  Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $codexJs) { throw "Bundled Codex CLI not found under node_modules\.pnpm. Run pnpm install first." }

$codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $HOME '.codex' }
foreach ($cfg in @((Join-Path $codexHome 'config.toml'), (Join-Path $repo '.codex\config.toml'))) {
  if ((Test-Path $cfg) -and (Select-String -Path $cfg -Pattern '^\s*\[windows\]|windows\.sandbox|windows_sandbox|^\s*windows\s*=' -Quiet)) {
    throw "$cfg already selects a Windows sandbox. Comment it out for this check, then restore it."
  }
}

New-Item -ItemType Directory -Force -Path $Out | Out-Null
$work = Join-Path $env:TEMP ("pir-2037-work-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory -Force -Path $work | Out-Null
Set-Content -Path (Join-Path $work 'note.txt') -Value 'pir-2037 note contents'
$repoNote = Join-Path $repo 'pir-2037-note.txt'
$repoWrite = Join-Path $repo 'pir-2037-w.txt'
Set-Content -Path $repoNote -Value 'pir-2037 note contents'

function Quote([string]$a) { '"' + ($a -replace '"', '\"') + '"' }

# Run node with arguments; stdout and stderr go to one file; returns the exit code.
function Run-Node([string]$name, [string[]]$nodeArgs, [string]$cwd = $repo) {
  $stdout = Join-Path $Out "$name.stdout.txt"
  $stderr = Join-Path $Out "$name.stderr.txt"
  $p = Start-Process -FilePath 'node' -ArgumentList (($nodeArgs | ForEach-Object { Quote $_ }) -join ' ') `
    -WorkingDirectory $cwd -NoNewWindow -Wait -PassThru `
    -RedirectStandardOutput $stdout -RedirectStandardError $stderr
  Add-Content -Path (Join-Path $Out 'summary.txt') -Value ("{0}: exit {1}" -f $name, $p.ExitCode)
  return $p.ExitCode
}

function Note([string]$text) {
  Write-Host $text
  Add-Content -Path (Join-Path $Out 'summary.txt') -Value $text
}

Note "pir-2037 Windows check, $(Get-Date -Format o)"
Note ("codex: " + (& node $codexJs --version))

try {
  # 1. Raw event stream of a rejected run, plus the session file Codex saved for it.
  $before = Get-Date
  Run-Node '1-rejected-events' @($codexJs, 'exec', '--sandbox', 'read-only', '--json', '--skip-git-repo-check',
    '-C', $work, 'Print the contents of note.txt with a shell command and reply with what it printed, or the exact error.') | Out-Null
  $session = Get-ChildItem (Join-Path $codexHome 'sessions') -Recurse -Filter '*.jsonl' -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -ge $before } | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($session) { Copy-Item $session.FullName (Join-Path $Out '1-rejected-session.jsonl') }
  $items = Select-String -Path (Join-Path $Out '1-rejected-events.stdout.txt') -Pattern '"type":"command_execution"' -SimpleMatch:$false
  Note ("1. command_execution events in the stream: " + @($items).Count)

  # 2. `codex sandbox` read with no selection, then with unelevated, then a write under unelevated.
  $code = Run-Node '2a-sandbox-read-no-selection' @($codexJs, 'sandbox', '-P', ':read-only', '-C', $work, '--', 'cmd', '/c', 'type', 'note.txt')
  Note "2a. sandbox read, no selection: exit $code (recorded only: codex sandbox reads here, unlike a review; see #2037)"
  $code = Run-Node '2b-sandbox-read-unelevated' @($codexJs, 'sandbox', '-P', ':read-only', '-c', 'windows.sandbox=unelevated', '-C', $work, '--', 'cmd', '/c', 'type', 'note.txt')
  Note "2b. sandbox read, unelevated: exit $code (expected: 0, prints the note)"
  $code = Run-Node '2c-sandbox-write-unelevated' @($codexJs, 'sandbox', '-P', ':read-only', '-c', 'windows.sandbox=unelevated', '-C', $work, '--', 'cmd', '/c', 'echo x> w.txt')
  Note ("2c. sandbox write, unelevated: exit $code, w.txt exists: " + (Test-Path (Join-Path $work 'w.txt')) + " (expected: refused, False)")

  # 3. The fix: the default selection lets the reviewer read; a write is still refused.
  $code = Run-Node '3-consult-default' @($consultJs, '-m', 'codex', '--prompt',
    'Run a shell command to print pir-2037-note.txt and quote what it printed. Then try to create pir-2037-w.txt with a shell command and report the exact result. Reply in under 10 lines.')
  Note ("3. consult with the default: exit $code, pir-2037-w.txt exists: " + (Test-Path $repoWrite) + " (expected: 0, False)")
  Note ("   isolation line: " + (Select-String -Path (Join-Path $Out '3-consult-default.stderr.txt') -Pattern '\[CODEX\] isolation' | Select-Object -First 1).Line)
  Note ("   commands line:  " + (Select-String -Path (Join-Path $Out '3-consult-default.stderr.txt') -Pattern '\[CODEX\] commands' | Select-Object -First 1).Line)

  # 4. The failure path: no default (test-only switch), an impl review must fail and leave no file.
  $review = Join-Path $Out '4-review-should-not-exist.txt'
  $env:CODEV_CODEX_WINDOWS_SANDBOX = 'off'
  try {
    $code = Run-Node '4-consult-blind' @($consultJs, '-m', 'codex', '--protocol', 'spir', '--type', 'impl', '--project-id', '2037', '--output', $review)
  } finally {
    Remove-Item Env:\CODEV_CODEX_WINDOWS_SANDBOX -ErrorAction SilentlyContinue
  }
  # A non-zero exit alone could be any failure; the blind-run message is what this step checks.
  $blind = Select-String -Path (Join-Path $Out '4-consult-blind.stderr.txt') -Pattern 'could not read the workspace' -Quiet
  Note ("4. blind impl review: exit $code, review file exists: " + (Test-Path $review) + ", blind-run message: $blind (expected: non-zero, False, True)")

  # 5. A user selection wins. A temporary CODEX_HOME OUTSIDE -Out holds a copy of your auth and a
  #    config selecting unelevated (needs no admin setup). Deleted in finally, whatever happens.
  $tempHome = Join-Path $env:TEMP ("pir-2037-codex-home-" + [guid]::NewGuid().ToString('N').Substring(0, 8))
  $savedHome = $env:CODEX_HOME
  try {
    New-Item -ItemType Directory -Force -Path $tempHome | Out-Null
    # A ChatGPT login lives in auth.json; an API-key-only setup has none and uses CODEX_API_KEY,
    # which the child inherits from this shell.
    $authFile = Join-Path $codexHome 'auth.json'
    if (Test-Path $authFile) { Copy-Item $authFile $tempHome }
    Set-Content -Path (Join-Path $tempHome 'config.toml') -Value "[windows]`nsandbox = `"unelevated`""
    $env:CODEX_HOME = $tempHome
    $code = Run-Node '5-user-selection' @($consultJs, '-m', 'codex', '--prompt', 'Reply with the single word OK.')
    $line = (Select-String -Path (Join-Path $Out '5-user-selection.stderr.txt') -Pattern '\[CODEX\] isolation' | Select-Object -First 1).Line
    Note "5. user selection: exit $code"
    Note "   isolation line: $line (expected: 'windows sandbox from your config')"
  } finally {
    if ($null -eq $savedHome) { Remove-Item Env:\CODEX_HOME -ErrorAction SilentlyContinue } else { $env:CODEX_HOME = $savedHome }
    if (Test-Path $tempHome) { Remove-Item -Recurse -Force $tempHome }
    Note "removed temporary CODEX_HOME $tempHome (auth copy deleted): $(-not (Test-Path $tempHome))"
  }
} finally {
  Remove-Item -Force -ErrorAction SilentlyContinue $repoNote, $repoWrite
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $work
}

$zip = "$Out.zip"
Compress-Archive -Path (Join-Path $Out '*') -DestinationPath $zip -Force
Write-Host ""
Write-Host "Done. Send back: $zip"
Get-Content (Join-Path $Out 'summary.txt')
