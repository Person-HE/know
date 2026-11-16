import { useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Plus,
  Library,
  Lock,
  Unlock,
  Trash2,
  Search,
  HardDrive,
  FileText,
  Snowflake,
  Settings2,
} from 'lucide-react';
import { toast } from 'sonner';
import { AppShell } from '@/app/layout/AppShell';
import {
  Button,
  EmptyState,
  Badge,
  Modal,
  Input,
  Spinner,
  Toggle,
  PageHeader,
  Panel,
  Toolbar,
  StatusPill,
  ListLayout,
  FormLayout,
  FormSection,
  FieldRow,
  SectionHeader,
  StaggerList,
  StaggerListItem,
} from '@/ui';
import { useKbStore } from '@/shared/stores';
import { kbApi } from '@/shared/api';
import { kbKeys } from '@/shared/api/queryKeys';
import { ROUTES } from '@/shared/constants/routes';
import { formatBytes } from '@/shared/utils/format';
import { cn } from '@/shared/utils/cn';

/* v2 · 知识库
   列表 → ListLayout（工具条 / 卡片清单 / 侧边说明）
   设置 → FormLayout（分区表单 / 侧边说明 / 固定操作条）
   全部 CRUD 走真实 kbApi；e2e 用的 li button 结构、文案与 placeholder 保持不变。 */

export function LibraryListPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const returnUrl = searchParams.get('returnUrl');
  const { setCurrentKb, setCurrentKbId, currentKbId } = useKbStore();
  const queryClient = useQueryClient();
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [desc, setDesc] = useState('');
  const [filter, setFilter] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<{ id: number; name: string } | null>(null);

  const { data: list, isLoading } = useQuery({
    queryKey: kbKeys.list(),
    queryFn: () => kbApi.list(),
  });

  const createMutation = useMutation({
    mutationFn: () => kbApi.create({ name: name.trim(), description: desc.trim() || undefined }),
    onSuccess: (kb) => {
      toast.success(`样方「${kb.name}」已创建`);
      setCreateOpen(false);
      setName('');
      setDesc('');
      setCurrentKbId(kb.id);
      queryClient.invalidateQueries({ queryKey: kbKeys.list() });
      navigate(returnUrl ? decodeURIComponent(returnUrl) : ROUTES.WORKSPACE);
    },
    onError: (e: Error) => toast.error(e.message || '创建失败'),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => kbApi.delete(id),
    onSuccess: () => {
      toast.success('样方已删除');
      setDeleteTarget(null);
      queryClient.invalidateQueries({ queryKey: kbKeys.list() });
    },
    onError: (e: Error) => toast.error(e.message || '删除失败'),
  });

  const kbs = useMemo(
    () => (list ?? []).filter((kb) => !filter.trim() || kb.name.includes(filter.trim())),
    [list, filter],
  );
  const totalDocs = (list ?? []).reduce((n, kb) => n + (kb.docCount ?? 0), 0);
  const totalBytes = (list ?? []).reduce((n, kb) => n + (kb.totalSizeBytes ?? 0), 0);
  const frozen = (list ?? []).filter((kb) => kb.isReadonly).length;

  return (
    <AppShell
      header={
        <Button size="sm" onClick={() => setCreateOpen(true)} leadingIcon={<Plus className="h-3.5 w-3.5" />}>
          新建样方
        </Button>
      }
    >
      <ListLayout
        maxWidth="1500px"
        detailWidth="300px"
        header={
          <PageHeader
            eyebrow="知识资产 · 样方"
            title="冻土样方"
            description="每个样方是一块独立冻土：文档、裂隙、任务与问答彼此隔离，切换样方即切换整套上下文。"
            actions={
              <Button onClick={() => setCreateOpen(true)} leadingIcon={<Plus className="h-4 w-4" />}>
                新建样方
              </Button>
            }
            metrics={[
              { label: '样方总数', value: list?.length ?? 0 },
              { label: '文档总数', value: totalDocs },
              { label: '占用空间', value: formatBytes(totalBytes) },
              { label: '封冻中', value: frozen },
            ]}
          />
        }
        toolbar={
          <Toolbar
            left={
              <>
                <span className="editorial-label text-caption">样方清单</span>
                <div className="w-56">
                  <Input
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    placeholder="按名称筛选样方…"
                    aria-label="按名称筛选样方"
                    leading={<Search className="h-4 w-4" />}
                  />
                </div>
                <StatusPill tone="idle">{kbs.length} / {list?.length ?? 0} 个可见</StatusPill>
              </>
            }
            right={
              <>
                <Badge tone="melt">当前样方 #{currentKbId ?? '—'}</Badge>
                <Button size="sm" variant="secondary" onClick={() => setCreateOpen(true)}>
                  新建样方
                </Button>
              </>
            }
          />
        }
        list={
          isLoading ? (
            <div className="flex h-40 items-center justify-center">
              <Spinner />
            </div>
          ) : !list || list.length === 0 ? (
            <div className="p-6">
              <EmptyState
                eyebrow="第一块冻土"
                icon={<Snowflake className="h-7 w-7" />}
                title="还没有样方"
                description="创建第一个样方，导入文件后即可检索、蒸馏与问答。"
                steps={[
                  { label: '新建一个样方', hint: '给它一个能认出来的名字' },
                  { label: '扫描 / 导入文档', hint: '支持文本、PDF、Docx' },
                  { label: '回到工作台开始检索', hint: '向量索引会自动建立' },
                ]}
                action={<Button onClick={() => setCreateOpen(true)}>新建样方</Button>}
              />
            </div>
          ) : kbs.length === 0 ? (
            <div className="p-6">
              <EmptyState compact title="没有匹配的样方" description={`没有名称包含「${filter}」的样方。`} />
            </div>
          ) : (
            <StaggerList className="grid gap-3 p-4 md:grid-cols-2 2xl:grid-cols-3">
              {kbs.map((kb) => (
                <StaggerListItem
                  key={kb.id}
                  className={cn(
                    'group relative rounded-xl border border-border bg-bg-secondary p-4',
                    'shadow-paper-1 transition-all hover:-translate-y-0.5 hover:shadow-paper-2',
                    kb.id === currentKbId && 'border-primary/60',
                  )}
                >
                  <button
                    type="button"
                    className="block w-full text-left"
                    onClick={() => {
                      setCurrentKb(kb.id, kb.name, kb.isReadonly);
                      navigate(returnUrl ? decodeURIComponent(returnUrl) : ROUTES.WORKSPACE);
                    }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary-50 text-primary">
                          <Library className="h-4 w-4" />
                        </span>
                        <h2 className="truncate text-h4 font-semibold text-text">{kb.name}</h2>
                      </div>
                      {kb.isReadonly ? (
                        <Badge tone="neutral">
                          <Lock className="mr-1 inline h-3 w-3" />
                          封冻
                        </Badge>
                      ) : (
                        <Badge tone="melt">
                          <Unlock className="mr-1 inline h-3 w-3" />
                          活土
                        </Badge>
                      )}
                    </div>
                    {kb.description && (
                      <p className="mt-2.5 line-clamp-2 text-body-sm leading-relaxed text-text-tertiary">
                        {kb.description}
                      </p>
                    )}
                    <div className="mt-3 flex flex-wrap gap-3 border-t border-divider pt-2.5 font-mono text-caption tabular-nums text-text-secondary">
                      <span className="inline-flex items-center gap-1">
                        <FileText className="h-3 w-3" />
                        {kb.docCount} 文件
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <HardDrive className="h-3 w-3" />
                        {formatBytes(kb.totalSizeBytes)}
                      </span>
                      <span>#{kb.id}</span>
                    </div>
                  </button>
                  {/* e2e 依赖：li 内最后一个 button 是删除；group-hover 显隐不影响 DOM 级事件 */}
                  <div className="absolute right-3 top-3 hidden gap-1 group-hover:flex">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => navigate(`/libraries/${kb.id}/settings`)}
                    >
                      设置
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setDeleteTarget({ id: kb.id, name: kb.name })}
                      aria-label={`删除样方 ${kb.name}`}
                    >
                      <Trash2 className="h-3.5 w-3.5 text-error" />
                    </Button>
                  </div>
                </StaggerListItem>
              ))}
            </StaggerList>
          )
        }
        detail={
          <div className="p-4">
            <Panel eyebrow="编辑室说明" title="什么是样方？">
              <div className="space-y-3 text-body-sm leading-relaxed text-text-secondary">
                <p>
                  样方是知识的最小隔离单位。文档、向量索引、图谱关系、草稿与后台任务都挂在样方下，删除样方会保留 tombstone，不会误伤其它样方。
                </p>
                <div className="paper-inset rounded-lg px-3 py-2.5">
                  <div className="editorial-label mb-1.5 text-caption">状态</div>
                  <div className="flex flex-col gap-1.5">
                    <span className="inline-flex items-center gap-2">
                      <Unlock className="h-3.5 w-3.5 text-primary" /> 活土：可改写、导入、蒸馏
                    </span>
                    <span className="inline-flex items-center gap-2">
                      <Lock className="h-3.5 w-3.5 text-text-tertiary" /> 封冻：只读问答
                    </span>
                  </div>
                </div>
                <p className="text-caption text-text-tertiary">
                  点击卡片进入工作台；悬停可展开「设置」与删除入口。
                </p>
              </div>
            </Panel>
          </div>
        }
      />

      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="新建冻土样方"
        description="样方创建后会在本机知识库目录下建立独立 vault，并写入 SQLite。"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>
              取消
            </Button>
            <Button
              disabled={!name.trim() || createMutation.isPending}
              isLoading={createMutation.isPending}
              onClick={() => createMutation.mutate()}
            >
              创建
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          <FieldRow label="名称" htmlFor="kb-name" hint="用于在顶栏与切换器中辨认，可随时改名。">
            <Input
              id="kb-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：研究笔记"
            />
          </FieldRow>
          <FieldRow label="描述（可选）" htmlFor="kb-desc">
            <Input id="kb-desc" value={desc} onChange={(e) => setDesc(e.target.value)} />
          </FieldRow>
        </div>
      </Modal>

      <Modal
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        title="删除样方"
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeleteTarget(null)}>
              取消
            </Button>
            <Button
              variant="danger"
              isLoading={deleteMutation.isPending}
              onClick={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}
            >
              确认删除
            </Button>
          </>
        }
      >
        <p className="text-body-sm leading-relaxed text-text-secondary">
          将删除「{deleteTarget?.name}」及其目录（tombstone 保留）。此操作不可撤销。
        </p>
      </Modal>
    </AppShell>
  );
}

export function LibrarySettingsPage() {
  const { kbId } = useParams();
  const id = Number(kbId);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { setCurrentKb } = useKbStore();
  const [name, setName] = useState('');
  const [loaded, setLoaded] = useState(false);

  const { data: kb } = useQuery({
    queryKey: kbKeys.detail(id),
    queryFn: () => kbApi.get(id),
    enabled: Number.isFinite(id),
  });

  if (kb && !loaded) {
    setName(kb.name);
    setLoaded(true);
  }

  const updateMutation = useMutation({
    mutationFn: () => kbApi.update(id, { name: name.trim() }),
    onSuccess: (updated) => {
      toast.success('已保存');
      setCurrentKb(updated.id, updated.name, updated.isReadonly);
      queryClient.invalidateQueries({ queryKey: kbKeys.detail(id) });
      queryClient.invalidateQueries({ queryKey: kbKeys.list() });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const readonlyMutation = useMutation({
    mutationFn: (v: boolean) => kbApi.setReadonly(id, { isReadonly: v }),
    onSuccess: (updated) => {
      toast.success(updated.isReadonly ? '已封冻' : '已解冻为活土层');
      setCurrentKb(updated.id, updated.name, updated.isReadonly);
      queryClient.invalidateQueries({ queryKey: kbKeys.detail(id) });
      queryClient.invalidateQueries({ queryKey: kbKeys.list() });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <AppShell
      header={
        <Button size="sm" variant="secondary" onClick={() => navigate(ROUTES.KB_LIST)}>
          返回列表
        </Button>
      }
    >
      <FormLayout
        maxWidth="1180px"
        header={
          <PageHeader
            eyebrow="知识资产 · 样方参数"
            title="样方参数"
            description="改名与封冻状态都会真实写回 SQLite，并在顶栏与切换器中立即生效。"
            breadcrumb={`冻土样方 / #${id} / 参数`}
            actions={
              <Button size="sm" variant="secondary" onClick={() => navigate(ROUTES.KB_LIST)}>
                返回列表
              </Button>
            }
            metrics={[
              { label: '文档', value: kb?.docCount ?? '—' },
              { label: '体积', value: kb ? formatBytes(kb.totalSizeBytes) : '—' },
              { label: '状态', value: kb?.isReadonly ? '封冻' : '活土' },
            ]}
          />
        }
        form={
          <>
            <FormSection
              eyebrow="01 · 基本信息"
              title="名称"
              description="名称只影响展示，不改变 vault 目录与文档 ID。"
            >
              <FieldRow label="样方名称" htmlFor="kb-settings-name">
                <Input id="kb-settings-name" value={name} onChange={(e) => setName(e.target.value)} />
              </FieldRow>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  disabled={!name.trim() || updateMutation.isPending}
                  isLoading={updateMutation.isPending}
                  onClick={() => updateMutation.mutate()}
                >
                  保存名称
                </Button>
                <span className="text-caption text-text-tertiary">改动即时持久化，可再次修改。</span>
              </div>
            </FormSection>

            <FormSection
              eyebrow="02 · 写入策略"
              title="封冻开关"
              description="封冻后 AI 问答仍可用，但所有改写、导入、蒸馏写入将被拒绝。"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-bg-secondary px-4 py-3">
                <div>
                  <div className="text-body-sm font-medium text-text">
                    {kb?.isReadonly ? '当前：封冻（只读）' : '当前：活土层（可写）'}
                  </div>
                  <div className="mt-0.5 text-caption text-text-tertiary">
                    封冻用于归档已定稿的材料，避免误写。
                  </div>
                </div>
                <Toggle
                  checked={!!kb?.isReadonly}
                  disabled={readonlyMutation.isPending}
                  onChange={(v) => readonlyMutation.mutate(v)}
                  label={kb?.isReadonly ? '当前：封冻' : '当前：活土层'}
                />
              </div>
            </FormSection>

            <SectionHeader
              eyebrow="03 · 原始读数"
              title="服务端真实字段"
              description="下列数值直接来自 /api/v1/knowledge-bases/{id}，未做任何前端推测。"
            />
            <div className="paper-card rounded-xl px-5 py-4 font-mono text-caption leading-relaxed text-text-secondary">
              <div>id = {kb?.id ?? '—'}</div>
              <div>name = {kb?.name ?? '—'}</div>
              <div>isReadonly = {String(kb?.isReadonly ?? '—')}</div>
              <div>docCount = {kb?.docCount ?? '—'}</div>
              <div>totalSizeBytes = {kb?.totalSizeBytes ?? '—'}</div>
              <div>createdAt = {kb?.createdAt ?? '—'}</div>
            </div>
          </>
        }
        aside={
          <>
            <Panel eyebrow="编辑室说明" title="封冻会影响什么">
              <div className="space-y-2.5 text-body-sm leading-relaxed text-text-secondary">
                <p><span className="font-medium text-text">仍可用：</span>检索问答、图谱查看、文件预览、导出。</p>
                <p><span className="font-medium text-text">被拒绝：</span>文档写回、草稿确认覆盖、导入、蒸馏入库、关系抽取。</p>
                <p className="text-caption text-text-tertiary">
                  拒绝发生在后端鉴权层，不是前端禁用按钮——即使绕过 UI 也会返回明确错误码。
                </p>
              </div>
            </Panel>
            <Panel eyebrow="操作" title="回到清单" >
              <Button
                size="sm"
                variant="secondary"
                leadingIcon={<Settings2 className="h-3.5 w-3.5" />}
                onClick={() => navigate(ROUTES.KB_LIST)}
              >
                查看全部样方
              </Button>
            </Panel>
          </>
        }
      />
    </AppShell>
  );
}
