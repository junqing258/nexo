import React, { useState } from "react";
import { Check, FolderSearch } from "lucide-react";
import { TEAM_TEMPLATES } from "@nexo/shared";
import { Badge } from "@/components/ui/badge";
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

        <div className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-ink">团队名称</label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如：AI 软件开发团队" />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-ink">本机项目仓库路径</label>
            <div className="flex gap-2">
              <Input
                value={repoPath}
                onChange={(e) => setRepoPath(e.target.value)}
                placeholder="/path/to/your/git-repo"
              />
              <Button variant="outline" size="sm" className="h-9.5 shrink-0 px-4" onClick={() => void handlePickRepo()}>
                <FolderSearch className="h-3.5 w-3.5" />
                选择目录
              </Button>
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-xs font-medium text-ink">团队角色与协调模板</label>
            <div className="space-y-2.5">
              {TEAM_TEMPLATES.map((tpl, idx) => {
                const selected = templateId === tpl.id;
                const meshClass = idx === 0 ? "studio-avatar-jade" : "studio-avatar-teal";
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => setTemplateId(tpl.id)}
                    className={cn(
                      "flex w-full items-start gap-3.5 rounded-[14px] border p-3.5 text-left transition-all duration-150 cursor-pointer",
                      selected
                        ? "border-brand bg-brand-soft/45"
                        : "border-hairline bg-card hover:bg-soft-cloud/60"
                    )}
                  >
                    <span className={cn("mt-0.5 h-10 w-10 shrink-0 rounded-[10px] shadow-[0_1px_3px_rgba(0,0,0,0.1)]", meshClass)} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-[13px] font-medium text-ink">{tpl.name}</span>
                          <Badge variant="outline" className="text-[10px]">
                            {tpl.agents.length} 位 Agent
                          </Badge>
                        </div>
                        {selected && (
                          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand text-brand-foreground">
                            <Check className="h-3 w-3" />
                          </span>
                        )}
                      </div>
                      <div className="mt-1 text-xs leading-relaxed text-graphite">{tpl.description}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => onOpenChange(false)}>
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
