#!/usr/bin/env node
/**
 * Claude Code runs this when a session the Helmspace runner started needs permission for a step (a hook the runner
 * adds to the sessions it starts). It hands the question to the runner on this machine, which puts it to the agent's
 * person on the task, and answers Claude Code with their allow or deny.
 *
 *   node ask.mjs <file> <taskId>     the file holds the runner's local address and key (readable only by you)
 *
 * When the runner can't be reached, or anything else goes wrong, it says nothing: Claude Code then asks the way it
 * would without it.
 */
import { readFileSync } from 'node:fs';
import { request } from 'node:http';

const [file, taskId] = process.argv.slice(2);

function post(url, key, body) {
  return new Promise((done, fail) => {
    const req = request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { text += d; });
      res.on('end', () => (res.statusCode === 200 ? done(text) : fail(new Error(String(res.statusCode)))));
    });
    req.on('error', fail);
    req.end(JSON.stringify(body));
  });
}

try {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const hook = JSON.parse(input);
  const { url, key } = JSON.parse(readFileSync(file, 'utf8'));
  if (!/^http:\/\/127\.0\.0\.1:\d+\/ask$/.test(url)) throw new Error('Not the runner.');
  const got = JSON.parse(await post(url, key, { taskId, sessionId: hook.session_id, tool: hook.tool_name, input: hook.tool_input }));
  if (got.behavior === 'allow' || got.behavior === 'deny') {
    const decision = got.behavior === 'allow' ? { behavior: 'allow' } : { behavior: 'deny', message: String(got.message ?? 'Denied on the task.') };
    process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } }));
  }
} catch {
  // Claude Code asks the usual way.
}
