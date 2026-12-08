import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

async function runGit(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, {
    cwd,
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout.trim();
}

export class GitWorktreeManager {
  private readonly workspacesRoot: string;

  constructor(workspacesRoot: string) {
    this.workspacesRoot = workspacesRoot;
  }

  async inspectRepository(repoPath: string): Promise<{ isGitRepo: boolean; defaultBranch: string }> {
    try {
      await runGit(repoPath, ["rev-parse", "--is-inside-work-tree"]);
      let defaultBranch = "main";
      try {
        const ref = await runGit(repoPath, ["symbolic-ref", "--short", "HEAD"]);
        if (ref) defaultBranch = ref;
      } catch {
        defaultBranch = "main";
      }
      return { isGitRepo: true, defaultBranch };
    } catch {
      return { isGitRepo: false, defaultBranch: "main" };
    }
  }

  async ensureAgentWorktree(opts: {
    repoPath: string;
    defaultBranch: string;
    teamId: string;
    agentId: string;
    agentRole: string;
    accessMode: "read_only" | "read_write";
  }): Promise<{ worktreePath: string; branch: string }> {
    if (opts.accessMode === "read_only") {
      return { worktreePath: opts.repoPath, branch: opts.defaultBranch };
    }

    const inspect = await this.inspectRepository(opts.repoPath);
    if (!inspect.isGitRepo) {
      return { worktreePath: opts.repoPath, branch: opts.defaultBranch };
    }

    const shortId = opts.agentId.slice(0, 8);
    const safeRole = opts.agentRole.replace(/[^a-zA-Z0-9_-]/g, "");
    const worktreePath = path.join(this.workspacesRoot, opts.teamId, `${safeRole}-${shortId}`);
    const branch = `nexo/${safeRole}/${shortId}`;

    await fs.mkdir(path.dirname(worktreePath), { recursive: true });

    try {
      await fs.access(path.join(worktreePath, ".git"));
      return { worktreePath, branch };
    } catch {
      // Create isolated worktree on dedicated branch
      await runGit(opts.repoPath, ["worktree", "add", "-B", branch, worktreePath, opts.defaultBranch]);
      return { worktreePath, branch };
    }
  }

  async syncBranchForReview(worktreePath: string, targetBranchOrSha: string): Promise<void> {
    try {
      await runGit(worktreePath, ["checkout", targetBranchOrSha]);
    } catch {
      // Best-effort sync in local workspaces
    }
  }

  async getDiff(
    worktreePath: string,
    baseBranch: string
  ): Promise<{ branch: string | null; diff: string; changedFiles: string[] }> {
    const inspect = await this.inspectRepository(worktreePath);
    if (!inspect.isGitRepo) {
      return { branch: null, diff: "", changedFiles: [] };
    }

    const branch = await runGit(worktreePath, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => null);
    const statusOut = await runGit(worktreePath, ["status", "--short"]).catch(() => "");
    const changedFiles = statusOut
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);

    let diff = "";
    try {
      diff = await runGit(worktreePath, ["diff", `${baseBranch}...HEAD`]);
      const workingDiff = await runGit(worktreePath, ["diff"]);
      if (workingDiff) {
        diff = [diff, workingDiff].filter(Boolean).join("\n");
      }
    } catch {
      diff = await runGit(worktreePath, ["diff"]).catch(() => "");
    }

    return { branch, diff, changedFiles };
  }

  async removeWorktree(repoPath: string, worktreePath: string): Promise<void> {
    if (repoPath === worktreePath) return;
    try {
      await runGit(repoPath, ["worktree", "remove", "--force", worktreePath]);
      await runGit(repoPath, ["worktree", "prune"]);
    } catch {
      await fs.rm(worktreePath, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}
