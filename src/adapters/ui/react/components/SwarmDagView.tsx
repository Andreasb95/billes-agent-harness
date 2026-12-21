import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Clock,
  Code2,
  FileCode2,
  FlaskConical,
  GitBranch,
  Loader2,
  Wrench,
  X,
} from 'lucide-react';
import type { SwarmPlan } from '../../../../config/schemas/swarmPlan';
import type { PackageStatusInfo, ToolActivityInfo } from '../types';

interface SwarmDagViewProps {
  plan: SwarmPlan;
  packageStatuses: PackageStatusInfo[];
  toolActivities: ToolActivityInfo[];
  selectedId: string | null;
  onSelectId: (id: string | null) => void;
}

interface UnifiedNode {
  id: string;
  kind: 'dev' | 'test';
  title: string;
  subtitle: string;
  instructions: string;
  files: string[];
  deps: string[];
  testClasses?: string[];
  status: string;
  errorSummary?: string;
  layer: number;
}

interface EdgePath {
  id: string;
  from: string;
  to: string;
  d: string;
  highlighted: boolean;
}

export const SwarmDagView: React.FC<SwarmDagViewProps> = ({
  plan,
  packageStatuses,
  toolActivities,
  selectedId,
  onSelectId,
}) => {
  const [filter, setFilter] = useState<'all' | 'dev' | 'test' | 'running' | 'passed' | 'failed'>('all');
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [edges, setEdges] = useState<EdgePath[]>([]);

  const canvasRef = useRef<HTMLDivElement>(null);
  const nodeRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const statusById = useMemo(() => {
    const map = new Map<string, PackageStatusInfo>();
    for (const s of packageStatuses) {
      map.set(s.packageId, s);
    }
    return map;
  }, [packageStatuses]);

  const allNodes = useMemo<UnifiedNode[]>(() => {
    const devDepth = new Map<string, number>();
    const devMap = new Map(plan.developerPackages.map((p) => [p.id, p]));

    const computeDepth = (id: string, visiting = new Set<string>()): number => {
      if (devDepth.has(id)) return devDepth.get(id)!;
      if (visiting.has(id)) return 0;
      visiting.add(id);
      const pkg = devMap.get(id);
      if (!pkg || !pkg.dependsOn || pkg.dependsOn.length === 0) {
        devDepth.set(id, 0);
        return 0;
      }
      let maxParent = 0;
      for (const dep of pkg.dependsOn) {
        if (devMap.has(dep)) {
          maxParent = Math.max(maxParent, computeDepth(dep, visiting) + 1);
        }
      }
      devDepth.set(id, maxParent);
      return maxParent;
    };

    for (const p of plan.developerPackages) {
      computeDepth(p.id);
    }
    const maxDevLayer = Math.max(0, ...Array.from(devDepth.values()));

    const devNodes: UnifiedNode[] = plan.developerPackages.map((p) => {
      const st = statusById.get(p.id);
      return {
        id: p.id,
        kind: 'dev',
        title: p.title,
        subtitle: p.specialty,
        instructions: p.instructions,
        files: p.allowedFiles,
        deps: p.dependsOn || [],
        status: st?.status || 'pending',
        errorSummary: st?.errorSummary,
        layer: devDepth.get(p.id) ?? 0,
      };
    });

    const testNodes: UnifiedNode[] = (plan.testPackages || []).map((tp) => {
      const st = statusById.get(tp.id);
      return {
        id: tp.id,
        kind: 'test',
        title: tp.title,
        subtitle: `${tp.testClassNames.length} test class${tp.testClassNames.length === 1 ? '' : 'es'}`,
        instructions: tp.instructions,
        files: tp.allowedFiles,
        deps: tp.targetDeveloperPackages || [],
        testClasses: tp.testClassNames,
        status: st?.status || 'pending',
        errorSummary: st?.errorSummary,
        layer: maxDevLayer + 1,
      };
    });

    return [...devNodes, ...testNodes];
  }, [plan, statusById]);

  const counts = useMemo(() => {
    let passed = 0;
    let running = 0;
    let failed = 0;
    let pending = 0;
    for (const n of allNodes) {
      if (n.status === 'passed' || n.status === 'completed') passed++;
      else if (n.status === 'running' || n.status === 'in-progress') running++;
      else if (n.status === 'failed' || n.status === 'error') failed++;
      else pending++;
    }
    return { total: allNodes.length, passed, running, failed, pending };
  }, [allNodes]);

  const filteredNodes = useMemo(() => {
    return allNodes.filter((n) => {
      if (filter === 'dev') return n.kind === 'dev';
      if (filter === 'test') return n.kind === 'test';
      if (filter === 'running') return n.status === 'running' || n.status === 'in-progress';
      if (filter === 'passed') return n.status === 'passed' || n.status === 'completed';
      if (filter === 'failed') return n.status === 'failed' || n.status === 'error';
      return true;
    });
  }, [allNodes, filter]);

  const layers = useMemo(() => {
    const grouped = new Map<number, UnifiedNode[]>();
    for (const n of filteredNodes) {
      const arr = grouped.get(n.layer) || [];
      arr.push(n);
      grouped.set(n.layer, arr);
    }
    return Array.from(grouped.entries()).sort((a, b) => a[0] - b[0]);
  }, [filteredNodes]);

  const activeFocusId = hoveredId || selectedId;

  const recomputeEdges = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      setEdges([]);
      return;
    }
    const cRect = canvas.getBoundingClientRect();
    const nextEdges: EdgePath[] = [];

    for (const node of filteredNodes) {
      const toEl = nodeRefs.current[node.id];
      if (!toEl) continue;
      const toRect = toEl.getBoundingClientRect();
      const x2 = toRect.left - cRect.left;
      const y2 = toRect.top - cRect.top + toRect.height / 2;

      for (const depId of node.deps) {
        const fromEl = nodeRefs.current[depId];
        if (!fromEl) continue;
        const fromRect = fromEl.getBoundingClientRect();
        const x1 = fromRect.right - cRect.left;
        const y1 = fromRect.top - cRect.top + fromRect.height / 2;
        const dx = Math.max(28, Math.abs(x2 - x1) * 0.5);
        const d = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
        const highlighted = Boolean(activeFocusId && (activeFocusId === node.id || activeFocusId === depId));
        nextEdges.push({
          id: `${depId}->${node.id}`,
          from: depId,
          to: node.id,
          d,
          highlighted,
        });
      }
    }
    setEdges(nextEdges);
  }, [filteredNodes, activeFocusId]);

  useEffect(() => {
    recomputeEdges();
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => recomputeEdges());
    ro.observe(canvas);
    window.addEventListener('resize', recomputeEdges);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', recomputeEdges);
    };
  }, [recomputeEdges]);

  const selectedNode = useMemo(
    () => (selectedId ? allNodes.find((n) => n.id === selectedId) || null : null),
    [allNodes, selectedId]
  );

  const dependentsOfSelected = useMemo(
    () => (selectedNode ? allNodes.filter((n) => n.deps.includes(selectedNode.id)) : []),
    [allNodes, selectedNode]
  );

  const selectedTools = useMemo(() => {
    if (!selectedNode) return [];
    return toolActivities.filter((t) => {
      const hay = `${t.role || ''} ${t.summary || ''} ${t.toolName || ''}`.toLowerCase();
      return hay.includes(selectedNode.id.toLowerCase());
    });
  }, [toolActivities, selectedNode]);

  const pctPassed = counts.total > 0 ? (counts.passed / counts.total) * 100 : 0;
  const pctRunning = counts.total > 0 ? (counts.running / counts.total) * 100 : 0;
  const pctFailed = counts.total > 0 ? (counts.failed / counts.total) * 100 : 0;

  return (
    <div className="swarm-dag-root">
      {/* Progress & Filter Header */}
      <div className="swarm-header">
        <div className="swarm-progress-wrap">
          <div className="swarm-progress-label">
            <span>
              <strong>Swarm Execution</strong> &middot; {counts.passed}/{counts.total} packages passed
            </span>
            <span className="mono">{Math.round(pctPassed)}%</span>
          </div>
          <div className="swarm-progress-bar">
            <div className="swarm-seg-passed" style={{ width: `${pctPassed}%` }} />
            <div className="swarm-seg-running" style={{ width: `${pctRunning}%` }} />
            <div className="swarm-seg-failed" style={{ width: `${pctFailed}%` }} />
          </div>
        </div>

        <div className="swarm-meta-pills">
          {([
            { id: 'all', label: `All (${counts.total})` },
            { id: 'dev', label: 'Developer' },
            { id: 'test', label: 'Tester' },
            { id: 'running', label: `Running (${counts.running})` },
            { id: 'passed', label: `Passed (${counts.passed})` },
            { id: 'failed', label: `Failed (${counts.failed})` },
          ] as const).map((f) => (
            <button
              key={f.id}
              type="button"
              className={`dag-filter-pill${filter === f.id ? ' active' : ''}`}
              onClick={() => setFilter(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Interactive Layered DAG Canvas */}
      <div className="dag-canvas-scroll">
        <div className="dag-canvas-wrap" ref={canvasRef}>
          <svg className="dag-edges-svg" aria-hidden="true">
            <defs>
              <marker id="dag-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                <path d="M 0 1 L 7 4 L 0 7 z" fill="var(--border-strong)" />
              </marker>
              <marker id="dag-arrow-active" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                <path d="M 0 1 L 7 4 L 0 7 z" fill="var(--accent)" />
              </marker>
            </defs>
            {edges.map((e) => (
              <path
                key={e.id}
                d={e.d}
                className={`dag-edge-path${e.highlighted ? ' highlighted' : ''}`}
                markerEnd={e.highlighted ? 'url(#dag-arrow-active)' : 'url(#dag-arrow)'}
              />
            ))}
          </svg>

          <div className="dag-columns">
            {layers.map(([layerIdx, nodes]) => {
              const isTestLayer = nodes.every((n) => n.kind === 'test');
              const layerTitle = isTestLayer
                ? 'Tester Swarm'
                : layerIdx === 0
                  ? 'Layer 1 · Foundation'
                  : `Layer ${layerIdx + 1} · Dependent`;
              return (
                <div key={layerIdx} className="dag-column">
                  <div className="dag-layer-title">{layerTitle}</div>
                  <div className="dag-column-nodes">
                    {nodes.map((node) => {
                      const isSel = selectedId === node.id;
                      const isDimmed =
                        Boolean(activeFocusId) &&
                        activeFocusId !== node.id &&
                        !node.deps.includes(activeFocusId!) &&
                        !allNodes.find((x) => x.id === activeFocusId)?.deps.includes(node.id);
                      const statusClass =
                        node.status === 'passed' || node.status === 'completed'
                          ? 'is-passed'
                          : node.status === 'running' || node.status === 'in-progress'
                            ? 'is-running'
                            : node.status === 'failed' || node.status === 'error'
                              ? 'is-failed'
                              : 'is-pending';

                      return (
                        <button
                          key={node.id}
                          ref={(el) => {
                            nodeRefs.current[node.id] = el;
                          }}
                          type="button"
                          className={`dag-node pkg-node ${statusClass}${isSel ? ' selected' : ''}${isDimmed ? ' dimmed' : ''}`}
                          onMouseEnter={() => setHoveredId(node.id)}
                          onMouseLeave={() => setHoveredId(null)}
                          onClick={() => onSelectId(isSel ? null : node.id)}
                        >
                          <div className="dag-node-top">
                            <span className={`dag-role-tag ${node.kind}`}>
                              {node.kind === 'dev' ? <Code2 size={12} /> : <FlaskConical size={12} />}
                              <span>{node.kind === 'dev' ? 'DEV' : 'TEST'}</span>
                            </span>
                            <span className={`pill pill-${node.status}`}>
                              {node.status === 'running' && (
                                <Loader2 size={11} className="spin-inline" style={{ marginRight: 4 }} />
                              )}
                              {node.status === 'passed' && (
                                <CheckCircle2 size={11} style={{ marginRight: 4 }} />
                              )}
                              {node.status === 'failed' && (
                                <AlertCircle size={11} style={{ marginRight: 4 }} />
                              )}
                              {node.status === 'pending' && (
                                <Clock size={11} style={{ marginRight: 4 }} />
                              )}
                              {node.status}
                            </span>
                          </div>

                          <div className="dag-node-title">{node.title}</div>

                          <div className="dag-node-meta">
                            <span className="mono">{node.id}</span>
                            <span>&middot;</span>
                            <span>{node.subtitle}</span>
                          </div>

                          <div className="dag-node-foot">
                            <span className="dag-foot-stat">
                              <FileCode2 size={12} />
                              {node.files.length} file{node.files.length === 1 ? '' : 's'}
                            </span>
                            {node.deps.length > 0 && (
                              <span className="dag-foot-stat">
                                <GitBranch size={12} />
                                {node.deps.length} dep{node.deps.length === 1 ? '' : 's'}
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Interactive Package Inspector */}
      {selectedNode && (
        <div className="subcard dag-detail-panel">
          <div className="dag-detail-head">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <span className={`dag-role-tag ${selectedNode.kind}`}>
                {selectedNode.kind === 'dev' ? 'Developer Package' : 'Tester Package'}
              </span>
              <h4 style={{ margin: 0 }}>{selectedNode.title}</h4>
              <code className="mono" style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                {selectedNode.id}
              </code>
              <span className={`pill pill-${selectedNode.status}`}>{selectedNode.status}</span>
            </div>
            <button
              type="button"
              className="icon-btn"
              aria-label="Close package inspector"
              onClick={() => onSelectId(null)}
            >
              <X size={16} />
            </button>
          </div>

          <div className="dag-detail-grid">
            <div className="dag-detail-col">
              <div className="dag-detail-section-label">Instructions</div>
              <p className="dag-detail-desc">{selectedNode.instructions}</p>

              {selectedNode.errorSummary && (
                <div className="dag-error-box">
                  <strong>Error:</strong> {selectedNode.errorSummary}
                </div>
              )}

              {(selectedNode.deps.length > 0 || dependentsOfSelected.length > 0) && (
                <div className="dag-deps-row">
                  {selectedNode.deps.length > 0 && (
                    <div>
                      <span className="dag-detail-section-label">Depends On</span>
                      <div className="dag-dep-chips">
                        {selectedNode.deps.map((depId) => (
                          <button
                            key={depId}
                            type="button"
                            className="dag-dep-chip"
                            onClick={() => onSelectId(depId)}
                          >
                            <span>{depId}</span>
                            <ArrowRight size={11} />
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  {dependentsOfSelected.length > 0 && (
                    <div>
                      <span className="dag-detail-section-label">Unblocks / Tested By</span>
                      <div className="dag-dep-chips">
                        {dependentsOfSelected.map((d) => (
                          <button
                            key={d.id}
                            type="button"
                            className="dag-dep-chip"
                            onClick={() => onSelectId(d.id)}
                          >
                            <span>{d.id}</span>
                            <ArrowRight size={11} />
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="dag-detail-col">
              <div className="dag-detail-section-label">
                Scoped Files ({selectedNode.files.length})
              </div>
              <ul className="dag-file-list">
                {selectedNode.files.map((f) => (
                  <li key={f} className="dag-file-item mono">
                    <FileCode2 size={13} style={{ flexShrink: 0, color: 'var(--accent-text)' }} />
                    <span>{f}</span>
                  </li>
                ))}
              </ul>

              {selectedNode.testClasses && selectedNode.testClasses.length > 0 && (
                <div style={{ marginTop: 10 }}>
                  <div className="dag-detail-section-label">Test Classes</div>
                  <div className="dag-dep-chips">
                    {selectedNode.testClasses.map((tc) => (
                      <span key={tc} className="gate-pill">{tc}</span>
                    ))}
                  </div>
                </div>
              )}

              {selectedTools.length > 0 && (
                <div style={{ marginTop: 10 }}>
                  <div className="dag-detail-section-label">
                    Package Tool Activity ({selectedTools.length})
                  </div>
                  <div className="dag-tool-mini-list">
                    {selectedTools.slice(-5).map((t, idx) => (
                      <div key={idx} className="dag-tool-mini-row">
                        <Wrench size={12} />
                        <span className="mono">{t.toolName}</span>
                        <span style={{ color: 'var(--text-muted)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {t.summary}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
