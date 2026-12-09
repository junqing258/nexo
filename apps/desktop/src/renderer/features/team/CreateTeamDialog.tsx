import React, { useState } from "react";
import { FolderSearch } from "lucide-react";
import { TEAM_TEMPLATES } from "@nexo/shared";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useNexoStore } from "@/stores/useNexoStore";

export function CreateTeamDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const { init, selectTeam } = useNexoStore();
  const [name, setName] = useState("新研发团队");
  const [repoPath, setRepoPath] = useState("");
  const [templateId, setTemplateId] = useState(TEAM_TEMPLATES[0]!.id);

  const handlePickRepo = async () => {
    const picked = await window.nexo.os.pickRepoFolder();
    if (picked) {
      setRepoPath(picked.path);
    }
  };

  const handleCreate = async () => {
    if (!name.trim() || !repoPath.trim()) return;
    const snap = await window.nexo.team.create({
      name: name.trim(),
      repoPath: repoPath.trim(),
      templateId,
    });
    await init(snap.team.id);
    await selectTeam(snap.team.id);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>新建 AI 协作团队</DialogTitle>
          <DialogDescription>
            每个团队窗体固定为 1 位人类 × 多位异构 Agent，并绑定一个本机 Git 仓库。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3.5">
          <div className="space-y-1">
            <label className="text-xs font-medium text-foreground/85">团队名称</label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：AI 软件开发团队" />
          </div>

          <div className="space-y-1">
            <label className="text-xs font-medium text-foreground/85">本机项目仓库路径</label>
            <div className="flex gap-2">
              <Input
                value={repoPath}
                onChange={(e) => setRepoPath(e.target.value)}
                placeholder="/path/to/your/git-repo"
              />
              <Button variant="outline" onClick={() => void handlePickRepo()}>
                <FolderSearch className="h-3.5 w-3.5" />
                选择目录
              </Button>
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground/85">团队角色与协调模板</label>
            <div className="space-y-2">
              {TEAM_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.id}
                  onClick={() => setTemplateId(tpl.id)}
                  className={cn(
                    "w-full rounded-lg border p-3 text-left transition-colors cursor-pointer",
                    templateId === tpl.id
                      ? "border-foreground/50 bg-accent"
                      : "border-border bg-surface-input hover:bg-accent/50"
                  )}
                >
                  <div className="text-xs font-semibold text-foreground">{tpl.name}</div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">{tpl.description}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button onClick={() => void handleCreate()} disabled={!name.trim() || !repoPath.trim()}>
              创建团队
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
