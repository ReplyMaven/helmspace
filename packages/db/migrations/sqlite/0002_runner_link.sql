-- A machine is linked from the page the runner opens: the one-time code is made there, and only the runner that
-- opened the page can use it. The code is bound to that runner's PKCE challenge (S256), checked with its verifier.
ALTER TABLE agent_runners ADD COLUMN pair_challenge TEXT;
-- The version the machine's runner runs (its build id), so Settings can say when a newer one waits for a restart.
ALTER TABLE agent_runners ADD COLUMN runner_version TEXT;
