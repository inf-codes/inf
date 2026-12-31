-- Older workspaces did not record Git's per-worktree administrative directory.
-- Use the conventional checkout layout until Git verifies the path on attach.
ALTER TABLE workspaces ADD COLUMN is_worktree INTEGER NOT NULL DEFAULT 0 CHECK(is_worktree IN (0, 1));
UPDATE workspaces
SET is_worktree = (SELECT git_dir NOT IN (workspaces.path || '/.git', workspaces.path || '\.git')
                   FROM projects WHERE projects.id = workspaces.project_id);
