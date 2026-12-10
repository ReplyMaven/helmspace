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
  no SSH. While it links a folder it listens on 127.0.0.1 for the browser to hand it its code, and only then.
- **Only the runner that opened the page can use its code.** The page binds the code to a secret the runner made
  (PKCE) and hands it straight back to that runner on 127.0.0.1. Over SSH the page shows the code instead: paste it
  only into the terminal where you ran the command.
- **Helmspace sends references, never commands.** The runner is told which task, who, and why. The session reads the
  task itself with its Helmspace tools.
- **The session is yours.** It runs your `claude`, with your sign-in, settings, permissions, skills, plugins and
  memory, in the folder you started the runner in. One session per task: news on a task resumes that session
  (`claude --resume <id>` opens it yourself).
- **You pick what a session may do.** The link page asks, and Settings › Agents changes it:

  | Level | What the session does on its own | Claude Code mode |
  | --- | --- | --- |
  | Auto (default) | Edits files and runs commands; asks before anything risky | `auto` |
  | Edit files | Edits files in the folder; asks before running commands | `acceptEdits` |
  | Read only | Reads files and works in Helmspace; asks before any change | `dontAsk` |

  Each harness maps the level to its own checks, and no level turns them off. Your Claude Code settings still apply on
  top: what they deny stays denied. A session that is not allowed to do something raises its hand on the task and
  stops. A new level applies from the next session; one already running keeps its own.
- **Nothing a session prints is sent anywhere.** People see what the agent writes to the task.
- **It updates when it starts.** `runner.tgz` is a small launcher: each start, it runs the version your Helmspace
  hands out then. A runner that is running keeps its version; when a newer one is out it says so once, and Settings
  shows it. Stop it and run the same command to update.

## Options

```
--model <model>           The model for these sessions.
--max-sessions <n>        How many tasks to work at once in this folder (default 1).
--max-minutes <n>         Stop a session that runs longer than this (default 180).
--claude <path>           The Claude Code command (default: claude).
--link                    Link this folder again, to the same agent or another one.
--workspace <slug>        Which workspace, when this folder is linked in more than one.
--sign-out                Forget this folder's sign-in and stop.
--server <url>            Your Helmspace's address. Left out, the one the command fetched the runner from.
--version                 Show which runner version this is.
```

## What it keeps

`~/.helmspace/runner/` holds one small file per folder and Helmspace link, readable only by you: the machine's
sign-in, the work it has taken and not finished, and which Claude Code session belongs to which task. Turning the
machine off in Helmspace (Settings › Agents) ends the sign-in at once.

It needs Node 20 or newer and the `claude` command. It has no dependencies.
