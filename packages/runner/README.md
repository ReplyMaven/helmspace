# Helmspace runner

Starts Claude Code on your own machine when its agent gets work in Helmspace, and picks the same session up again
when there is news on a task.

You do not install it. Run this in the folder Claude Code should work in, with your Helmspace's address:

```sh
npx -y https://your-helmspace/runner.tgz
```

The first time, it opens Helmspace in your browser: sign in and pick the agent that starts there. On a machine with
no browser (over SSH), it prints a link to open on your own computer and asks for the code that page shows. Keep it
running. The same command starts it again later, and it never changes: Settings › Agents shows it too.

## What it does

- **It only calls out.** It holds a request open to Helmspace for work. Nothing can call into the machine: no tunnel,
  no SSH. It listens on 127.0.0.1 only: for the browser to hand it its code while it links a folder, and for its own
  sessions, which reach Helmspace through it with a key only they are given.
- **Only the runner that opened the page can use its code.** The page binds the code to a secret the runner made
  (PKCE) and hands it straight back to that runner on 127.0.0.1. Over SSH the page shows the code instead: paste it
  only into the terminal where you ran the command.
- **Helmspace sends references, never commands.** The runner is told which task, who, and why. The session reads the
  task itself with its Helmspace tools.
- **The session is yours.** It runs your `claude`, with your sign-in, settings, permissions, skills, plugins and
  memory, in the folder you started the runner in. One session per task: news on a task resumes that session. The
  task shows where it started, and its … menu copies the resume command and the session's id for you.
- **Every task starts right away.** Each task with work gets its own session as soon as it lands, alongside any
  already running: one long task holds up no other. `--max-sessions` sets a limit.
- **You pick what a session may do.** The link page asks, and Settings › Agents changes it:

  | Level | What the session does on its own | Claude Code mode |
  | --- | --- | --- |
  | Auto (default) | Edits files and runs commands; asks before anything risky | `auto` |
  | Edit files | Edits files in the folder; asks before running commands | `acceptEdits` |
  | Read only | Reads files and works in Helmspace; asks before any change | `default` |

  Each harness maps the level to its own checks, and no level turns them off. Your Claude Code settings still apply on
  top: what they deny stays denied. A new level applies from the next session; one already running keeps its own.
- **It asks you on the task.** When a session needs permission for a step, it raises its hand on the task ("Can I
  write `src/app.ts`?") and waits. Allow or Deny there, or reply yes or no, and the session carries on. Only you, the
  agent's person, see what it asks and can answer; teammates see what kind of step it is. A step too long to read
  there is denied, and the session is told to do it in smaller steps. With no answer while the session may still run,
  or once the runner stops, the step is denied, and the hand shows it was not answered.
- **Its sessions can show in Claude Code itself.** Off unless you turn it on: on the link page, in Settings › Agents
  (… › Show in its native harness), or with `--show-in-harness` (`--no-show-in-harness` keeps it off, whatever
  Helmspace says). Each session then runs in the background with Remote Control, so `claude agents`, the Claude app
  and claude.ai/code show it, and you can watch or continue it there. It still works in this folder, not in a new
  worktree. In a folder Claude Code does not trust yet, sessions run in the runner only, and Settings says why: run `claude`
  there once and accept its prompt.
- **Nothing a session prints is sent anywhere.** People see what the agent writes to the task.
- **It updates when it starts.** `runner.tgz` is a small launcher: each start, it runs the version your Helmspace
  hands out then. A runner that is running keeps its version; when a newer one is out it says so once, and Settings
  shows it. Stop it and run the same command to update.

## Options

```
--model <model>           The model for these sessions.
--show-in-harness         Also show its sessions in Claude Code itself. Left out, the switch in Helmspace decides.
--no-show-in-harness      Never show them there, whatever Helmspace says.
--max-sessions <n>        Work at most this many tasks at once. Left out, every task with work starts right away.
--max-minutes <n>         Stop a session that runs longer than this (default 180).
--claude <path>           The Claude Code command (default: claude).
--link                    Link this folder again, to the same agent or another one.
--workspace <slug>        Which workspace, when this folder is linked in more than one.
--sign-out                Forget this folder's sign-in and stop.
--server <url>            Your Helmspace's address. Left out, the one the command fetched the runner from.
--version                 Show which runner version this is.
-- <options>              Everything after -- goes to Claude Code as it is, for each session.
```

Options after `--` are yours, for example `-- --add-dir ../shared`. The ones the runner sets itself (how a session
runs, resumes, connects to Helmspace and what it may do, such as `-p`, `--resume` or `--permission-mode`) are
refused there.

## What it keeps

`~/.helmspace/runner/` holds one small file per folder and Helmspace link, readable only by you: the machine's
sign-in, the work it has taken and not finished, which Claude Code session belongs to which task, and how its
sessions reach it on 127.0.0.1. Turning the
machine off in Helmspace (Settings › Agents) ends the sign-in at once.

It needs Node 20 or newer and the `claude` command. It has no dependencies.
