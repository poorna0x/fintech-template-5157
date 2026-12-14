import { useCallback, useEffect, useRef, useState, type DragEvent, type ReactNode } from 'react';
import { ArrowLeft, ChevronDown, GripVertical, Loader2, Plus, Save } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { supabase } from '@/lib/supabaseClient';
import {
  ensureLeadCatalogLoaded,
  invalidateLeadCatalogCache,
  type LeadCatalog,
  type LeadCostRuleRow,
  type LeadSourceRow,
  type ServiceSubTypeRow,
} from '@/lib/leadCatalog';

type Props = {
  onBack: () => void;
};

type DropHint = { index: number; position: 'before' | 'after' } | null;

function reorderList<T>(items: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= items.length) return items;
  const next = [...items];
  const [moved] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(to, next.length)), 0, moved);
  return next;
}

function resolveInsertIndex(from: number, overIndex: number, position: 'before' | 'after'): number {
  let insertAt = position === 'before' ? overIndex : overIndex + 1;
  if (from < insertAt) insertAt -= 1;
  return insertAt;
}

const AUTO_SCROLL_EDGE_PX = 80;
const AUTO_SCROLL_MAX_SPEED = 20;

function findScrollableAncestor(node: HTMLElement | null): HTMLElement {
  let parent = node?.parentElement ?? null;
  while (parent) {
    const { overflowY } = window.getComputedStyle(parent);
    if (
      (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') &&
      parent.scrollHeight > parent.clientHeight + 1
    ) {
      return parent;
    }
    parent = parent.parentElement;
  }
  return document.documentElement;
}

function autoScrollContainer(scrollEl: HTMLElement, clientY: number): void {
  const isWindow = scrollEl === document.documentElement || scrollEl === document.body;
  const top = isWindow ? 0 : scrollEl.getBoundingClientRect().top;
  const bottom = isWindow ? window.innerHeight : scrollEl.getBoundingClientRect().bottom;
  const distFromBottom = bottom - clientY;
  const distFromTop = clientY - top;
  const nudge = (delta: number) => {
    if (isWindow) window.scrollBy(0, delta);
    else scrollEl.scrollTop += delta;
  };
  if (distFromBottom < AUTO_SCROLL_EDGE_PX) {
    const intensity = Math.min(1, (AUTO_SCROLL_EDGE_PX - Math.max(distFromBottom, 0)) / AUTO_SCROLL_EDGE_PX + 0.15);
    nudge(AUTO_SCROLL_MAX_SPEED * intensity);
  } else if (distFromTop < AUTO_SCROLL_EDGE_PX) {
    const intensity = Math.min(1, (AUTO_SCROLL_EDGE_PX - Math.max(distFromTop, 0)) / AUTO_SCROLL_EDGE_PX + 0.15);
    nudge(-AUTO_SCROLL_MAX_SPEED * intensity);
  }
}

function withSortOrder<T extends { sort_order: number }>(items: T[]): T[] {
  return items.map((item, index) => ({ ...item, sort_order: (index + 1) * 10 }));
}

function DragReorderList({
  ids,
  onReorder,
  renderRow,
}: {
  ids: string[];
  onReorder: (from: number, to: number) => void;
  renderRow: (index: number) => ReactNode;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const pointerYRef = useRef(0);
  const scrollRafRef = useRef<number | null>(null);
  const draggingRef = useRef(false);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dropHint, setDropHint] = useState<DropHint>(null);

  const clearDragState = useCallback(() => {
    draggingRef.current = false;
    if (scrollRafRef.current !== null) {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
    setDragIndex(null);
    setDropHint(null);
  }, []);

  const tickAutoScroll = useCallback(() => {
    if (!draggingRef.current) return;
    autoScrollContainer(findScrollableAncestor(listRef.current), pointerYRef.current);
    scrollRafRef.current = requestAnimationFrame(tickAutoScroll);
  }, []);

  useEffect(() => {
    if (dragIndex === null) return;
    const onDragOver = (event: DragEvent) => {
      pointerYRef.current = event.clientY;
      event.preventDefault();
    };
    document.addEventListener('dragover', onDragOver, { passive: false });
    return () => document.removeEventListener('dragover', onDragOver);
  }, [dragIndex]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current);
    };
  }, []);

  const handleDragStart = (index: number, event: DragEvent) => {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', String(index));
    if (event.currentTarget instanceof HTMLElement) {
      const row = event.currentTarget.closest('[data-drag-row]');
      if (row instanceof HTMLElement) event.dataTransfer.setDragImage(row, 24, 20);
    }
    pointerYRef.current = event.clientY;
    draggingRef.current = true;
    setDragIndex(index);
    setDropHint(null);
    if (scrollRafRef.current !== null) cancelAnimationFrame(scrollRafRef.current);
    scrollRafRef.current = requestAnimationFrame(tickAutoScroll);
  };

  const handleDragOver = (index: number, event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    pointerYRef.current = event.clientY;
    if (dragIndex === null || dragIndex === index) {
      setDropHint(null);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const position: 'before' | 'after' = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    setDropHint((prev) => (prev?.index === index && prev.position === position ? prev : { index, position }));
  };

  const handleDrop = (overIndex: number, event: DragEvent) => {
    event.preventDefault();
    if (dragIndex === null) {
      clearDragState();
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const position: 'before' | 'after' = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    const insertAt = resolveInsertIndex(dragIndex, overIndex, position);
    if (insertAt !== dragIndex) onReorder(dragIndex, insertAt);
    clearDragState();
  };

  return (
    <div
      ref={listRef}
      className="space-y-1.5"
      onDragOver={(event) => {
        if (dragIndex === null) return;
        event.preventDefault();
        pointerYRef.current = event.clientY;
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropHint(null);
      }}
    >
      {ids.map((id, index) => {
        const isDragging = dragIndex === index;
        const showBefore = dropHint?.index === index && dropHint.position === 'before' && dragIndex !== index;
        const showAfter = dropHint?.index === index && dropHint.position === 'after' && dragIndex !== index;
        return (
          <div
            key={id}
            data-drag-row
            onDragOver={(event) => handleDragOver(index, event)}
            onDrop={(event) => handleDrop(index, event)}
            className={cn(
              'relative rounded-lg border bg-card transition-[opacity,border-color] duration-150',
              isDragging ? 'border-dashed border-sky-300 bg-sky-50/40 opacity-40' : 'border-border'
            )}
          >
            {showBefore ? (
              <div className="pointer-events-none absolute left-2 right-2 top-0 z-10 h-0.5 -translate-y-1/2 rounded-full bg-sky-600" aria-hidden />
            ) : null}
            {showAfter ? (
              <div className="pointer-events-none absolute bottom-0 left-2 right-2 z-10 h-0.5 translate-y-1/2 rounded-full bg-sky-600" aria-hidden />
            ) : null}
            <div className="flex items-start gap-1.5 p-2 sm:items-center">
              <div
                draggable
                onDragStart={(event) => handleDragStart(index, event)}
                onDragEnd={clearDragState}
                className="mt-1 flex h-8 w-8 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground hover:bg-muted active:cursor-grabbing sm:mt-0"
                aria-label="Drag to reorder"
                role="button"
              >
                <GripVertical className="h-4 w-4" />
              </div>
              <span className="mt-2 w-5 shrink-0 text-xs tabular-nums text-muted-foreground sm:mt-0">{index + 1}</span>
              <div className="min-w-0 flex-1">{renderRow(index)}</div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function slugify(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 48) || 'item';
}

export default function LeadCatalogSettingsPage({ onBack }: Props) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [catalog, setCatalog] = useState<LeadCatalog | null>(null);
  const [expandedSourceId, setExpandedSourceId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await ensureLeadCatalogLoaded({ force: true, includeInactive: true });
      setCatalog(structuredClone(data));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Failed to load lead catalog');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const rulesForSource = useCallback(
    (sourceId: string): LeadCostRuleRow[] =>
      (catalog?.rules || []).filter((r) => r.lead_source_id === sourceId),
    [catalog?.rules]
  );

  const patchSource = (id: string, patch: Partial<LeadSourceRow>) => {
    setCatalog((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        sources: prev.sources.map((s) => (s.id === id ? { ...s, ...patch } : s)),
      };
    });
  };

  const patchSubType = (id: string, patch: Partial<ServiceSubTypeRow>) => {
    setCatalog((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        subTypes: prev.subTypes.map((s) => (s.id === id ? { ...s, ...patch } : s)),
      };
    });
  };

  const setRuleCost = (sourceId: string, subTypeId: string, cost: number) => {
    setCatalog((prev) => {
      if (!prev) return prev;
      const existing = prev.rules.find(
        (r) => r.lead_source_id === sourceId && r.service_sub_type_id === subTypeId
      );
      if (existing) {
        return {
          ...prev,
          rules: prev.rules.map((r) =>
            r.id === existing.id ? { ...r, cost_inr: cost } : r
          ),
        };
      }
      return {
        ...prev,
        rules: [
          ...prev.rules,
          {
            id: `new-${sourceId}-${subTypeId}`,
            lead_source_id: sourceId,
            service_sub_type_id: subTypeId,
            cost_inr: cost,
            priority: 20,
          },
        ],
      };
    });
  };

  const reorderSources = (from: number, to: number) => {
    setCatalog((prev) => {
      if (!prev) return prev;
      const sorted = [...prev.sources].sort((a, b) => a.sort_order - b.sort_order);
      return { ...prev, sources: withSortOrder(reorderList(sorted, from, to)) };
    });
  };

  const reorderSubTypes = (from: number, to: number) => {
    setCatalog((prev) => {
      if (!prev) return prev;
      const sorted = [...prev.subTypes].sort((a, b) => a.sort_order - b.sort_order);
      return { ...prev, subTypes: withSortOrder(reorderList(sorted, from, to)) };
    });
  };

  const addSource = () => {
    const label = window.prompt('New lead source name');
    if (!label?.trim()) return;
    const slug = slugify(label);
    setCatalog((prev) => {
      if (!prev) return prev;
      const maxSort = Math.max(0, ...prev.sources.map((s) => s.sort_order));
      return {
        ...prev,
        sources: [
          ...prev.sources,
          {
            id: `new-src-${Date.now()}`,
            slug,
            label: label.trim(),
            sort_order: maxSort + 10,
            active: true,
            requires_otp: false,
            allow_custom_text: false,
            default_cost_inr: 0,
            aliases: [],
          },
        ],
      };
    });
  };

  const addSubType = () => {
    const label = window.prompt('New sub-service name');
    if (!label?.trim()) return;
    const slug = slugify(label);
    setCatalog((prev) => {
      if (!prev) return prev;
      const maxSort = Math.max(0, ...prev.subTypes.map((s) => s.sort_order));
      return {
        ...prev,
        subTypes: [
          ...prev.subTypes,
          {
            id: `new-sub-${Date.now()}`,
            slug,
            label: label.trim(),
            sort_order: maxSort + 10,
            active: true,
            allow_custom_text: false,
            aliases: [],
          },
        ],
      };
    });
  };

  const save = async () => {
    if (!catalog) return;
    setSaving(true);
    try {
      const sourceIdMap = new Map<string, string>();
      const subTypeIdMap = new Map<string, string>();

      for (const s of catalog.sources) {
        const row = {
          slug: s.slug,
          label: s.label,
          sort_order: s.sort_order,
          active: s.active,
          requires_otp: s.requires_otp,
          allow_custom_text: s.allow_custom_text,
          default_cost_inr: s.default_cost_inr,
          aliases: s.aliases,
          updated_at: new Date().toISOString(),
        };
        if (s.id.startsWith('new-')) {
          const { data, error } = await supabase.from('lead_sources').insert(row).select('id').single();
          if (error) throw error;
          sourceIdMap.set(s.id, data.id);
          s.id = data.id;
        } else {
          const { error } = await supabase.from('lead_sources').update(row).eq('id', s.id);
          if (error) throw error;
        }
      }

      for (const st of catalog.subTypes) {
        const row = {
          slug: st.slug,
          label: st.label,
          sort_order: st.sort_order,
          active: st.active,
          allow_custom_text: st.allow_custom_text,
          aliases: st.aliases,
          updated_at: new Date().toISOString(),
        };
        if (st.id.startsWith('new-')) {
          const { data, error } = await supabase
            .from('service_sub_types')
            .insert(row)
            .select('id')
            .single();
          if (error) throw error;
          subTypeIdMap.set(st.id, data.id);
          st.id = data.id;
        } else {
          const { error } = await supabase.from('service_sub_types').update(row).eq('id', st.id);
          if (error) throw error;
        }
      }

      const sourceIds = new Set(catalog.sources.map((s) => s.id));
      for (const r of catalog.rules) {
        const leadSourceId = sourceIdMap.get(r.lead_source_id) ?? r.lead_source_id;
        if (!sourceIds.has(leadSourceId)) continue;
        const serviceSubTypeId = r.service_sub_type_id
          ? subTypeIdMap.get(r.service_sub_type_id) ?? r.service_sub_type_id
          : null;
        const row = {
          lead_source_id: leadSourceId,
          service_sub_type_id: serviceSubTypeId,
          cost_inr: r.cost_inr,
          priority: r.priority,
          updated_at: new Date().toISOString(),
        };
        if (r.id.startsWith('new-')) {
          const { error } = await supabase.from('lead_cost_rules').upsert(row, {
            onConflict: 'lead_source_id,service_sub_type_id',
          });
          if (error) throw error;
        } else {
          const { error } = await supabase.from('lead_cost_rules').update(row).eq('id', r.id);
          if (error) throw error;
        }
      }

      invalidateLeadCatalogCache();
      toast.success('Lead catalog saved');
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  if (loading || !catalog) {
    return (
      <div className="flex min-h-[40vh] items-center justify-center gap-2 text-muted-foreground">
        <Loader2 className="h-5 w-5 animate-spin" />
        Loading lead catalog…
      </div>
    );
  }

  const sortedSources = [...catalog.sources].sort((a, b) => a.sort_order - b.sort_order);
  const sortedSubTypes = [...catalog.subTypes].sort((a, b) => a.sort_order - b.sort_order);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-1 pb-10 pt-1">
      <div className="flex items-center gap-2">
        <Button type="button" variant="ghost" size="sm" className="shrink-0" onClick={onBack}>
          <ArrowLeft className="mr-1 h-4 w-4" />
          Back
        </Button>
        <div className="min-w-0 flex-1">
          <h1 className="text-lg font-semibold tracking-tight">Lead costs</h1>
          <p className="text-xs text-muted-foreground">
            Drag a handle to set which lead shows first. Save to keep the order on job forms.
          </p>
        </div>
        <Button type="button" size="sm" disabled={saving} onClick={() => void save()}>
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="mr-1 h-4 w-4" />}
          Save
        </Button>
      </div>

      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <h2 className="text-sm font-semibold">Lead sources</h2>
          <Button type="button" variant="outline" size="sm" className="h-8" onClick={addSource}>
            <Plus className="mr-1 h-3.5 w-3.5" />
            Add
          </Button>
        </div>
        <DragReorderList ids={sortedSources.map((s) => s.id)} onReorder={reorderSources} renderRow={(index) => {
          const src = sortedSources[index];
          if (!src) return null;
          const expanded = expandedSourceId === src.id;
          const rules = rulesForSource(src.id);
          const activeSubs = sortedSubTypes.filter((st) => st.active);
          return (
            <div className={cn(!src.active && 'opacity-55')}>
              <div className="flex items-center gap-1.5">
                <Input
                  value={src.label}
                  onChange={(e) => patchSource(src.id, { label: e.target.value })}
                  className="h-8 min-w-0 flex-1 px-2 text-sm"
                  draggable={false}
                  onDragStart={(event) => event.preventDefault()}
                  aria-label={`Lead source ${index + 1}`}
                />
                <div className="relative shrink-0">
                  <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-xs text-muted-foreground">₹</span>
                  <Input
                    type="number"
                    min={0}
                    step={1}
                    value={src.default_cost_inr}
                    onChange={(e) => patchSource(src.id, { default_cost_inr: Number(e.target.value) || 0 })}
                    className="h-8 w-[4.25rem] pl-5 text-sm"
                    aria-label={`Default cost for ${src.label}`}
                    draggable={false}
                    onDragStart={(event) => event.preventDefault()}
                  />
                </div>
                <label className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground" title="Require OTP">
                  <Switch
                    checked={src.requires_otp}
                    onCheckedChange={(v) => patchSource(src.id, { requires_otp: v })}
                    aria-label={`Require OTP for ${src.label}`}
                  />
                  OTP
                </label>
                <label className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground" title="Show in the lead list">
                  <Switch
                    checked={src.active}
                    onCheckedChange={(v) => patchSource(src.id, { active: v })}
                    aria-label={`${src.label} active`}
                  />
                  On
                </label>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-8 shrink-0 px-1.5 text-xs"
                  onClick={() => setExpandedSourceId(expanded ? null : src.id)}
                  aria-expanded={expanded}
                  aria-label={expanded ? 'Hide sub-service costs' : 'Sub-service costs'}
                >
                  <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', expanded && 'rotate-180')} />
                </Button>
              </div>
              {expanded ? (
                <div className="mt-2 grid gap-1.5 border-t border-border pt-2 sm:grid-cols-2">
                  {activeSubs.map((st) => {
                    const rule = rules.find((r) => r.service_sub_type_id === st.id);
                    return (
                      <label key={st.id} className="flex items-center justify-between gap-2 rounded-md bg-muted/50 px-2 py-1">
                        <span className="min-w-0 truncate text-xs">{st.label}</span>
                        <Input
                          type="number"
                          min={0}
                          className="h-7 w-16 shrink-0 text-xs"
                          value={rule?.cost_inr ?? ''}
                          placeholder={String(src.default_cost_inr)}
                          aria-label={`${src.label} cost for ${st.label}`}
                          draggable={false}
                          onDragStart={(event) => event.preventDefault()}
                          onChange={(e) => {
                            const v = e.target.value;
                            if (v === '') {
                              setCatalog((prev) => {
                                if (!prev) return prev;
                                return {
                                  ...prev,
                                  rules: prev.rules.filter(
                                    (r) => !(r.lead_source_id === src.id && r.service_sub_type_id === st.id)
                                  ),
                                };
                              });
                              return;
                            }
                            setRuleCost(src.id, st.id, Number(v) || 0);
                          }}
                        />
                      </label>
                    );
                  })}
                </div>
              ) : null}
            </div>
          );
        }} />
      </section>

      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2 px-0.5">
          <h2 className="text-sm font-semibold">Sub-services</h2>
          <Button type="button" variant="outline" size="sm" className="h-8" onClick={addSubType}>
            <Plus className="mr-1 h-3.5 w-3.5" />
            Add
          </Button>
        </div>
        <DragReorderList ids={sortedSubTypes.map((s) => s.id)} onReorder={reorderSubTypes} renderRow={(index) => {
          const st = sortedSubTypes[index];
          if (!st) return null;
          return (
            <div className={cn('flex items-center gap-2', !st.active && 'opacity-55')}>
              <Input
                value={st.label}
                onChange={(e) => patchSubType(st.id, { label: e.target.value })}
                className="h-9 min-w-0 flex-1"
                draggable={false}
                onDragStart={(event) => event.preventDefault()}
                aria-label={`Sub-service ${index + 1}`}
              />
              <label className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                <Switch
                  checked={st.active}
                  onCheckedChange={(v) => patchSubType(st.id, { active: v })}
                  aria-label={`${st.label} active`}
                />
                On
              </label>
            </div>
          );
        }} />
      </section>
    </div>
  );
}
