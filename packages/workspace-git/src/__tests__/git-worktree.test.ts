import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GitWorktreeManager } from "../index.js";

function initTempGitRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexo-git-repo-"));
  execFileSync("git", ["init", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Nexo Test"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@nexo.local"], { cwd: dir });
  fs.writeFileSync(path.join(dir, "README.md"), "# Nexo Test Repo\n");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir });
  return dir;
}

describe("@nexo/workspace-git GitWorktreeManager", () => {
  it("isolates read_write agents in independent worktrees without conflicts and computes diffs", async () => {
    const repoDir = initTempGitRepo();
    const workspacesRoot = fs.mkdtempSync(path.join(os.tmpdir(), "nexo-wt-root-"));
    const manager = new GitWorktreeManager(workspacesRoot);

    try {
      const inspected = await manager.inspectRepository(repoDir);
      expect(inspected).toEqual({ isGitRepo: true, defaultBranch: "main" });

      // read_only agent stays on repoDir without creating a worktree
      const ro = await manager.ensureAgentWorktree({
        repoPath: repoDir,
        defaultBranch: "main",
        teamId: "team-1",
        agentId: "pm-11111111",
        agentRole: "pm",
        accessMode: "read_only",
      });
      expect(ro.worktreePath).toBe(repoDir);

      // Two read_write agents get independent worktrees and branches
      const devWt = await manager.ensureAgentWorktree({
        repoPath: repoDir,
        defaultBranch: "main",
        teamId: "team-1",
        agentId: "dev-22222222",
        agentRole: "developer",
        accessMode: "read_write",
      });
      const qaWt = await manager.ensureAgentWorktree({
        repoPath: repoDir,
        defaultBranch: "main",
        teamId: "team-1",
        agentId: "qa-33333333",
        agentRole: "qa",
        accessMode: "read_write",
      });

      expect(devWt.worktreePath).not.toBe(repoDir);
      expect(devWt.worktreePath).not.toBe(qaWt.worktreePath);
      expect(devWt.branch).toBe("nexo/developer/dev-2222");

      // Concurrent edits in dev worktree do not pollute main repo or qa worktree
      fs.writeFileSync(path.join(devWt.worktreePath, "README.md"), "# Edited by Dev\n");
      expect(fs.readFileSync(path.join(repoDir, "README.md"), "utf8")).toBe("# Nexo Test Repo\n");
      expect(fs.readFileSync(path.join(qaWt.worktreePath, "README.md"), "utf8")).toBe("# Nexo Test Repo\n");

      const diff = await manager.getDiff(devWt.worktreePath, "main");
      expect(diff.branch).toBe("nexo/developer/dev-2222");
      expect(diff.diff).toContain("Edited by Dev");
      expect(diff.changedFiles.length).toBeGreaterThan(0);

      // Cleanup removes isolated worktree
      await manager.removeWorktree(repoDir, devWt.worktreePath);
      await manager.removeWorktree(repoDir, qaWt.worktreePath);
      expect(fs.existsSync(devWt.worktreePath)).toBe(false);
    } finally {
      fs.rmSync(repoDir, { recursive: true, force: true });
      fs.rmSync(workspacesRoot, { recursive: true, force: true });
    }
  });
});
