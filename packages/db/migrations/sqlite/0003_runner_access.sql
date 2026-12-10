-- What the sessions a machine starts may do there, picked by the agent's person: auto (does what is safe on its own),
-- edit (edits files, asks for the rest) or read (asks for any change). Each harness maps the level to its own checks.
ALTER TABLE agent_runners ADD COLUMN access_level TEXT NOT NULL DEFAULT 'auto' CHECK (access_level IN ('auto', 'edit', 'read'));
-- The level the link page picked, applied when the machine it was made for links.
ALTER TABLE agent_runners ADD COLUMN pair_access_level TEXT CHECK (pair_access_level IN ('auto', 'edit', 'read'));
