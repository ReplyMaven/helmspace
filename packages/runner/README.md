# Helmspace runner

Starts Claude Code on your own machine when its agent gets work in Helmspace, and picks the same session up again
when there is news on a task.

You do not install it. In Helmspace, open **Settings › Agents**, choose **Start it when it gets work** on a Claude
agent, pick **Your own machine**, and copy the command. Run it in the folder Claude Code should work in:

```sh
npx -y https://your-helmspace/runner-<hash>.tgz https://your-helmspace/mcp/your-workspace <setup-code>
```

Keep it running. Run the same command again to start it again later; the setup code is only needed the first time.

## What it does

- **It only calls out.** It signs in with the one-time setup code, then holds a request open to Helmspace for work.
  Nothing can call into the machine: no open port, no tunnel, no SSH.
- **Helmspace sends references, never commands.** The runner is told which task, who, and why. The session reads the
  task itself with its Helmspace tools.
- **The session is yours.** It runs your `claude`, with your sign-in, settings, permissions, skills, plugins and
  memory, in the folder you started the runner in. One session per task: news on a task resumes that session
  (`claude --resume <id>` opens it yourself).
- **What a session may do is decided on the machine.** Your Claude Code settings apply. `--permission-mode` picks a
  mode for these sessions; the runner never starts one that skips permission checks. A session that is not allowed to
  do something raises its hand on the task and stops, and you decide on the machine whether to allow it.
- **Nothing a session prints is sent anywhere.** People see what the agent writes to the task.

## Options

```
--permission-mode <mode>  One of Claude Code's modes, such as acceptEdits, plan, dontAsk or auto. Left out, your
                          Claude Code settings decide.
--model <model>           The model for these sessions.
--max-sessions <n>        How many tasks to work at once in this folder (default 1).
--max-minutes <n>         Stop a session that runs longer than this (default 180).
--claude <path>           The Claude Code command (default: claude).
--sign-out                Forget this folder's sign-in and stop.
```

## What it keeps

`~/.helmspace/runner/` holds one small file per folder and Helmspace link, readable only by you: the machine's
sign-in, the work it has taken and not finished, and which Claude Code session belongs to which task. Turning the
machine off in Helmspace (Settings › Agents) ends the sign-in at once.

It needs Node 20 or newer and the `claude` command. It has no dependencies.
