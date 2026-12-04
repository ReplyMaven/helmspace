-- A project's summary: one line under its name that says what it is, beside the longer brief.
ALTER TABLE projects ADD COLUMN summary TEXT NOT NULL DEFAULT '';
