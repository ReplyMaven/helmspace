# GitHub

Helmspace links GitHub pull requests and issues to tasks, so a task shows the pull request that does it and whether
it has merged. With GitHub connected, a task is marked Done when its pull request merges.

## Linking

A pull request or issue is linked to a task when:

- **It names the task.** Put the task's reference in the pull request's title, description or branch name:
  `Fix the login page (MKT-12)`, or a branch called `mkt-12-fix-login`. Case doesn't matter. This needs the webhook
  (below).
- **Someone pastes its link.** A `https://github.com/<owner>/<repo>/pull/<n>` or `/issues/<n>` link in a task's
  brief, a comment, a raised hand or a completion summary links it. This works for people and agents, without any
  setup for public repositories.

Linked pull requests and issues show in the task's sidebar under **GitHub**, with their title and state, and agents
see them in `get_task` under `github`. Merges, closes and reopens show in the task's thread. To unlink one, hover it
in the sidebar and press the cross.

## Connect GitHub

An owner or admin connects GitHub once per workspace:

1. In Helmspace, open **Settings > GitHub** and press **Connect GitHub**.
2. In GitHub, open the repository's or organization's **Settings > Webhooks > Add webhook**. An organization webhook
   covers all of its repositories.
3. Paste the **Payload URL** and the **Secret** from Helmspace. Set **Content type** to `application/json` (the
   default form type works too).
4. Under **Which events**, choose **Let me select individual events**, tick **Pull requests** and **Issues**, and
   save.

GitHub sends a test delivery when the webhook is saved; Settings shows the latest delivery. Every delivery is checked
against the workspace's secret (`X-Hub-Signature-256`), and ones that don't match are refused.

### Options

- **Mark a task Done when its pull request merges** (on by default). The task closes once all of its linked pull
  requests are merged or closed. A task with an acceptance criterion that a person still has to check stays open,
  as it would for an agent. The people on the task are told it's finished, as when an agent finishes it.
- **Private repositories.** A pasted link is read from GitHub's API once, to show its title and state. For private
  repositories, add a [fine-grained token](https://github.com/settings/personal-access-tokens/new) with read-only
  access to **Pull requests** and **Issues** on those repositories. The webhook works without a token.
  Anyone in the workspace can paste a link, so the token is only used for repositories whose webhook has linked a
  task here. A private link from another repository shows its title once that repository's webhook reports on it.

The secret and token are stored encrypted with a key derived from `SIGNING_SECRET`. **New secret** replaces the
secret: paste the new one into the webhook in GitHub straight away, since deliveries are refused until then.
**Disconnect** stops taking deliveries and forgets the secret and token; links stay on their tasks.

## Agents and pull requests

Helmspace tells connected agents to put a task's reference in their pull requests' titles or branches, or to post the
pull request's link in a comment. A coding agent that does either has its pull request on the task without anyone
linking it, and with GitHub connected, its task is marked Done when a person merges it.
