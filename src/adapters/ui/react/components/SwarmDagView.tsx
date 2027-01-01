import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
  Bolt,
  CheckCircle2,
  Clock,
  Code2,
  Crosshair,
  FileCode2,
  FlaskConical,
  GitBranch,
  Loader2,
  Maximize2,
  Minus,
  MousePointerClick,
  Plus,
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

interface RawEdgeGeometry {
  id: string;
  from: string;
  to: string;
  d: string;
}

interface EdgePath extends RawEdgeGeometry {
  active: boolean;
  highlighted: boolean;
  dimmed: boolean;
}

const MIN_ZOOM = 0.4;
const MAX_ZOOM = 1.75;
const ZOOM_STEP = 0.15;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const SwarmDagView: React.FC<SwarmDagViewProps> = ({
  plan,
  packageStatuses,
  toolActivities,
  selectedId,
  onSelectId,
}) => {
  const [filter, setFilter] = useState<'all' | 'running' | 'pending' | 'passed' | 'failed'>('all');
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [highlightNeighbors, setHighlightNeighbors] = useState(false);
  const [rawEdges, setRawEdges] = useState<RawEdgeGeometry[]>([]);
  const [zoom, setZoom] = useState<number>(1);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const nodeRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const statusById = useMemo(() => {
    const map = new Map<string, PackageStatusInfo>();
    for (const s of packageStatuses) {
      map.set(s.packageId, s);
    }
    return map;
  }, [packageStatuses]);

  const topology = useMemo(() => {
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

    const devNodes = plan.developerPackages.map((p) => ({
      id: p.id,
      kind: 'dev' as const,
      title: p.title,
      subtitle: p.specialty,
      instructions: p.instructions,
      files: p.allowedFiles,
      deps: p.dependsOn || [],
      layer: devDepth.get(p.id) ?? 0,
    }));

    const testNodes = (plan.testPackages || []).map((tp) => ({
      id: tp.id,
      kind: 'test' as const,
      title: tp.title,
      subtitle: `${tp.testClassNames.length} test class${tp.testClassNames.length === 1 ? '' : 'es'}`,
      instructions: tp.instructions,
      files: tp.allowedFiles,
      deps: tp.targetDeveloperPackages || [],
      testClasses: tp.testClassNames,
      layer: maxDevLayer + 1,
    }));

    return [...devNodes, ...testNodes];
  }, [plan]);

  const allNodes = useMemo<UnifiedNode[]>(() => {
    return topology.map((n) => {
      const st = statusById.get(n.id);
      return {
        ...n,
        status: st?.status || 'pending',
        errorSummary: st?.errorSummary,
      };
    });
  }, [topology, statusById]);

  const nodeById = useMemo(() => new Map(allNodes.map((n) => [n.id, n])), [allNodes]);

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

  const layers = useMemo(() => {
    const grouped = new Map<number, UnifiedNode[]>();
    for (const n of allNodes) {
      const arr = grouped.get(n.layer) || [];
      arr.push(n);
      grouped.set(n.layer, arr);
    }
    return Array.from(grouped.entries()).sort((a, b) => a[0] - b[0]);
  }, [allNodes]);

  const activeFocusId = hoveredId || (highlightNeighbors ? selectedId : null) || selectedId;

  const isNeighbor = useCallback(
    (nodeId: string, focusId: string | null): boolean => {
      if (!focusId) return true;
      if (nodeId === focusId) return true;
      const focusNode = allNodes.find((n) => n.id === focusId);
      const targetNode = allNodes.find((n) => n.id === nodeId);
      return Boolean(
        focusNode?.deps.includes(nodeId) || targetNode?.deps.includes(focusId)
      );
    },
    [allNodes]
  );

  const matchesStateFilter = useCallback(
    (node: UnifiedNode): boolean => {
      if (filter === 'all') return true;
      if (filter === 'running') return node.status === 'running' || node.status === 'in-progress';
      if (filter === 'passed') return node.status === 'passed' || node.status === 'completed';
      if (filter === 'failed') return node.status === 'failed' || node.status === 'error';
      return node.status === 'pending' || node.status === 'queued';
    },
    [filter]
  );

  const recomputeEdgeGeometry = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      setRawEdges([]);
      return;
    }
    const cRect = canvas.getBoundingClientRect();
    const scale = canvas.offsetWidth > 0 && cRect.width > 0 ? cRect.width / canvas.offsetWidth : 1;
    const nextEdges: RawEdgeGeometry[] = [];

    const topoById = new Map(topology.map((n) => [n.id, n]));
    const isReachableThrough = (targetDep: string, viaIds: string[], visited = new Set<string>()): boolean => {
      for (const vid of viaIds) {
        if (visited.has(vid)) continue;
        visited.add(vid);
        const vNode = topoById.get(vid);
        if (!vNode) continue;
        if (vNode.deps.includes(targetDep)) return true;
        if (isReachableThrough(targetDep, vNode.deps, visited)) return true;
      }
      return false;
    };

    for (const node of topology) {
      const toEl = nodeRefs.current[node.id];
      if (!toEl) continue;
      const toRect = toEl.getBoundingClientRect();
      const x2 = (toRect.left - cRect.left) / scale;
      const y2 = (toRect.top - cRect.top + toRect.height / 2) / scale;
      const toHeight = toRect.height / scale;

      for (const depId of node.deps) {
        // Omit transitively implied edges (e.g. A -> C when A -> B -> C exists) so lines never overlap behind cards
        const otherDeps = node.deps.filter((id) => id !== depId);
        if (otherDeps.length > 0 && isReachableThrough(depId, otherDeps)) {
          continue;
        }
        const fromEl = nodeRefs.current[depId];
        if (!fromEl) continue;
        const fromRect = fromEl.getBoundingClientRect();
        const x1 = (fromRect.right - cRect.left) / scale;
        const y1 = (fromRect.top - cRect.top + fromRect.height / 2) / scale;
        const fromHeight = fromRect.height / scale;
        const fromNode = topoById.get(depId);
        const layerSpan = fromNode ? node.layer - fromNode.layer : 1;
        const dx = Math.max(32, Math.abs(x2 - x1) * 0.5);
        // Curve genuine skip-layer edges cleanly below intermediate cards
        const arcOffset = layerSpan > 1 ? Math.max(fromHeight, toHeight) * 0.65 + 24 : 0;
        const d =
          arcOffset > 0
            ? `M ${x1} ${y1} C ${x1 + dx * 0.6} ${y1 + arcOffset}, ${x2 - dx * 0.6} ${y2 + arcOffset}, ${x2} ${y2}`
            : `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;

        nextEdges.push({
          id: `${depId}->${node.id}`,
          from: depId,
          to: node.id,
          d,
        });
      }
    }
    setRawEdges(nextEdges);
  }, [topology]);

  useEffect(() => {
    recomputeEdgeGeometry();
    const canvas = canvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => recomputeEdgeGeometry());
    ro.observe(canvas);
    window.addEventListener('resize', recomputeEdgeGeometry);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', recomputeEdgeGeometry);
    };
  }, [recomputeEdgeGeometry]);

  const edges = useMemo<EdgePath[]>(() => {
    return rawEdges.map((edge) => {
      const node = nodeById.get(edge.to);
      const fromNode = nodeById.get(edge.from);
      const active = Boolean(
        node?.status === 'running' ||
          node?.status === 'in-progress' ||
          fromNode?.status === 'running' ||
          fromNode?.status === 'passed'
      );
      const highlighted = Boolean(
        activeFocusId && (activeFocusId === edge.to || activeFocusId === edge.from)
      );
      const dimmed = Boolean(
        (highlightNeighbors && selectedId && !highlighted) ||
          (filter !== 'all' &&
            ((node && !matchesStateFilter(node)) || (fromNode && !matchesStateFilter(fromNode))))
      );
      return {
        ...edge,
        active,
        highlighted,
        dimmed,
      };
    });
  }, [rawEdges, nodeById, activeFocusId, highlightNeighbors, selectedId, filter, matchesStateFilter]);

  useEffect(() => {
    if (!selectedId) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onSelectId(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedId, onSelectId]);

  const handleZoomOut = useCallback(() => {
    setZoom((z) => Math.max(MIN_ZOOM, Math.round((z - ZOOM_STEP) * 100) / 100));
  }, []);

  const handleZoomReset = useCallback(() => {
    setZoom(1);
  }, []);

  const handleZoomIn = useCallback(() => {
    setZoom((z) => Math.min(MAX_ZOOM, Math.round((z + ZOOM_STEP) * 100) / 100));
  }, []);

  const handleZoomFit = useCallback(() => {
    const scrollEl = scrollContainerRef.current;
    const canvasEl = canvasRef.current;
    if (!scrollEl || !canvasEl || canvasEl.offsetWidth <= 0) {
      setZoom(1);
      return;
    }
    const availWidth = Math.max(120, scrollEl.clientWidth - 24);
    const availHeight = Math.max(120, scrollEl.clientHeight - 24);
    const scaleX = availWidth / canvasEl.offsetWidth;
    const scaleY = canvasEl.offsetHeight > 0 ? availHeight / canvasEl.offsetHeight : 1;
    const fitted = Math.min(1, Math.max(MIN_ZOOM, Math.min(scaleX, scaleY)));
    setZoom(Math.round(fitted * 100) / 100);
  }, []);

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
    const targetId = selectedNode.id;
    const boundaryRe = new RegExp(`(?:^|[^a-zA-Z0-9_-])${escapeRegExp(targetId)}(?:$|[^a-zA-Z0-9_-])`, 'i');
    return toolActivities.filter((t) => {
      if (t.packageId !== undefined && t.packageId !== '') {
        return t.packageId === targetId;
      }
      const hay = `${t.role || ''} ${t.summary || ''} ${t.toolName || ''}`;
      return boundaryRe.test(hay);
    });
  }, [toolActivities, selectedNode]);

  const pctPassed = counts.total > 0 ? (counts.passed / counts.total) * 100 : 0;
  const pctRunning = counts.total > 0 ? (counts.running / counts.total) * 100 : 0;
  const pctFailed = counts.total > 0 ? (counts.failed / counts.total) * 100 : 0;

  return (
    <div className="swarm-dag-root">
      {/* Top Filter Pills & Topology Legend (HiveWatch layout with App tokens) */}
      <div className="hive-toolbar">
        <div className="hive-filter-group" role="group" aria-label="Filter swarm packages by state">
          <button
            type="button"
            className={`hive-filter-chip${filter === 'all' ? ' active' : ''}`}
            aria-pressed={filter === 'all'}
            onClick={() => setFilter('all')}
          >
            <span>All Packages ({counts.total})</span>
          </button>
          <button
            type="button"
            className={`hive-filter-chip${filter === 'running' ? ' active' : ''}`}
            aria-pressed={filter === 'running'}
            onClick={() => setFilter('running')}
          >
            <span className="hive-dot running" aria-hidden="true" />
            <span>Running ({counts.running})</span>
          </button>
          <button
            type="button"
            className={`hive-filter-chip${filter === 'pending' ? ' active' : ''}`}
            aria-pressed={filter === 'pending'}
            onClick={() => setFilter('pending')}
          >
            <span className="hive-dot pending" aria-hidden="true" />
            <span>Queued ({counts.pending})</span>
          </button>
          <button
            type="button"
            className={`hive-filter-chip${filter === 'passed' ? ' active' : ''}`}
            aria-pressed={filter === 'passed'}
            onClick={() => setFilter('passed')}
          >
            <span className="hive-dot passed" aria-hidden="true" />
            <span>Passed ({counts.passed})</span>
          </button>
          <button
            type="button"
            className={`hive-filter-chip${filter === 'failed' ? ' active' : ''}`}
            aria-pressed={filter === 'failed'}
            onClick={() => setFilter('failed')}
          >
            <span className="hive-dot failed" aria-hidden="true" />
            <span>Failed ({counts.failed})</span>
          </button>
        </div>

        <div className="hive-legend">
          <span className="hive-legend-item">
            <span className="hive-legend-line active" aria-hidden="true" />
            <span>Active handoff</span>
          </span>
          <span className="hive-legend-item">
            <span className="hive-legend-line queued" aria-hidden="true" />
            <span>Queued dependency</span>
          </span>
          <span className="hive-legend-item">
            <MousePointerClick size={14} aria-hidden="true" />
            <span>Click any node to inspect</span>
          </span>
          <div
            className="hive-zoom-controls"
            role="group"
            aria-label="Topology canvas zoom controls"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 4, marginLeft: 8 }}
          >
            <button
              type="button"
              className="btn-secondary btn-xs"
              aria-label="Zoom out"
              title="Zoom out"
              disabled={zoom <= MIN_ZOOM}
              onClick={handleZoomOut}
            >
              <Minus size={12} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="btn-secondary btn-xs mono"
              aria-label={`Reset zoom to 100%, currently ${Math.round(zoom * 100)}%`}
              title="Reset zoom to 100%"
              onClick={handleZoomReset}
              style={{ minWidth: 46 }}
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              className="btn-secondary btn-xs"
              aria-label="Zoom in"
              title="Zoom in"
              disabled={zoom >= MAX_ZOOM}
              onClick={handleZoomIn}
            >
              <Plus size={12} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="btn-secondary btn-xs btn-with-icon"
              aria-label="Fit topology to viewport"
              title="Fit to view"
              onClick={handleZoomFit}
            >
              <Maximize2 size={12} aria-hidden="true" />
              <span>Fit</span>
            </button>
          </div>
        </div>
      </div>

      {/* Main Swarm Topology Container + Docked Right Inspector Drawer */}
      <section className="hive-canvas-shell" aria-label="Interactive Swarm Topology Canvas">
        <div className="hive-stage-scroll" ref={scrollContainerRef}>
          <div
            className="hive-stage"
            ref={canvasRef}
            style={{
              transform: zoom !== 1 ? `scale(${zoom})` : undefined,
              transformOrigin: 'top left',
            }}
          >
            {/* SVG Edges & Animated Handoff Packets */}
            <svg className="hive-edges-svg" aria-hidden="true">
              <defs>
                <marker id="hive-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                  <path d="M 0 1 L 7 4 L 0 7 z" fill="var(--border-strong)" />
                </marker>
                <marker id="hive-arrow-active" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                  <path d="M 0 1 L 7 4 L 0 7 z" fill="var(--accent)" />
                </marker>
              </defs>
              {edges.map((e) => (
                <g key={e.id}>
                  <path
                    id={`edge-path-${e.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`}
                    d={e.d}
                    className={`hive-edge-path${e.active ? ' active' : ' queued'}${e.highlighted ? ' highlighted' : ''}${e.dimmed ? ' dimmed' : ''}`}
                    markerEnd={e.highlighted || e.active ? 'url(#hive-arrow-active)' : 'url(#hive-arrow)'}
                  />
                  {e.active && !e.dimmed && (
                    <circle r="3.2" fill="var(--accent)" className="hive-packet-dot">
                      <animateMotion dur="2.2s" repeatCount="indefinite" path={e.d} />
                    </circle>
                  )}
                </g>
              ))}
            </svg>

            {/* Stage Columns */}
            <div className="hive-columns">
              {layers.map(([layerIdx, nodes]) => {
                const isTestLayer = nodes.every((n) => n.kind === 'test');
                const layerTitle = isTestLayer
                  ? `${layerIdx + 1} · Verify & Guard`
                  : layerIdx === 0
                    ? '1 · Foundation'
                    : `${layerIdx + 1} · Dependent`;
                return (
                  <div key={layerIdx} className="hive-column">
                    <div className="hive-column-label">{layerTitle}</div>
                    <div className="hive-column-nodes">
                      {nodes.map((node) => {
                        const isSel = selectedId === node.id;
                        const matchesFilter = matchesStateFilter(node);
                        const matchesNeighbor = !highlightNeighbors || isNeighbor(node.id, selectedId);
                        const dimmed = !matchesFilter || !matchesNeighbor;
                        const isRunning = node.status === 'running' || node.status === 'in-progress';
                        const isPassed = node.status === 'passed' || node.status === 'completed';
                        const isFailed = node.status === 'failed' || node.status === 'error';

                        return (
                          <button
                            key={node.id}
                            ref={(el) => {
                              nodeRefs.current[node.id] = el;
                            }}
                            type="button"
                            className={`hive-node pkg-node${isSel ? ' selected' : ''}${dimmed ? ' dimmed' : ''}${isRunning ? ' is-running' : isPassed ? ' is-passed' : isFailed ? ' is-failed' : ' is-pending'}`}
                            aria-pressed={isSel}
                            aria-label={`${node.kind === 'dev' ? 'Developer' : 'Test'} package ${node.id}: ${node.title}, status ${node.status}, ${node.files.length} file${node.files.length === 1 ? '' : 's'}${node.deps.length > 0 ? `, ${node.deps.length} dependenc${node.deps.length === 1 ? 'y' : 'ies'}` : ''}`}
                            onMouseEnter={() => setHoveredId(node.id)}
                            onMouseLeave={() => setHoveredId(null)}
                            onClick={() => onSelectId(isSel ? null : node.id)}
                          >
                            <div className="hive-node-top">
                              <span className={`hive-node-icon ${node.kind}`}>
                                {node.kind === 'dev' ? <Code2 size={14} /> : <FlaskConical size={14} />}
                              </span>
                              <span className={`hive-status-pill ${isRunning ? 'running' : isPassed ? 'passed' : isFailed ? 'failed' : 'pending'}`}>
                                <span className="hive-status-dot-wrap">
                                  {isRunning && <span className="hive-pulse-ring" aria-hidden="true" />}
                                  <span className="hive-status-dot" aria-hidden="true" />
                                </span>
                                <span>{node.status}</span>
                              </span>
                            </div>

                            <div className="hive-node-title">{node.title}</div>

                            <div className="hive-node-sub mono">
                              <span>{node.id}</span>
                              <span>&middot;</span>
                              <span>{node.subtitle}</span>
                            </div>

                            <div className="hive-node-foot">
                              <span className="hive-foot-stat">
                                <FileCode2 size={12} />
                                {node.files.length} file{node.files.length === 1 ? '' : 's'}
                              </span>
                              {node.deps.length > 0 && (
                                <span className="hive-foot-stat">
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

        {/* Docked Right Inspector Drawer (HiveWatch style) */}
        {selectedNode && (
          <aside className="hive-inspector-drawer" aria-label="Selected Package Inspector">
            <div className="hive-insp-header">
              <div className="hive-insp-identity">
                <div className={`hive-insp-avatar ${selectedNode.kind}`}>
                  {selectedNode.kind === 'dev' ? <Code2 size={18} /> : <FlaskConical size={18} />}
                </div>
                <div style={{ minWidth: 0 }}>
                  <h4 className="hive-insp-title">{selectedNode.title}</h4>
                  <p className="hive-insp-subtitle mono">{selectedNode.id} &middot; {selectedNode.subtitle}</p>
                </div>
              </div>
              <button
                type="button"
                className="hive-close-btn"
                aria-label="Close inspector"
                onClick={() => onSelectId(null)}
              >
                <X size={16} />
              </button>
            </div>

            <div className="hive-insp-telemetry">
              <span className={`pill pill-${selectedNode.status}`}>
                {selectedNode.status === 'running' && <Loader2 size={11} className="spin-inline" style={{ marginRight: 4 }} />}
                {selectedNode.status === 'passed' && <CheckCircle2 size={11} style={{ marginRight: 4 }} />}
                {selectedNode.status === 'failed' && <AlertCircle size={11} style={{ marginRight: 4 }} />}
                {selectedNode.status === 'pending' && <Clock size={11} style={{ marginRight: 4 }} />}
                {selectedNode.status}
              </span>
              <span className="mono" style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                {selectedNode.files.length} file{selectedNode.files.length === 1 ? '' : 's'} &middot; {selectedTools.length} tool call{selectedTools.length === 1 ? '' : 's'}
              </span>
            </div>

            <div className="hive-insp-section">
              <span className="dag-detail-section-label">Instructions</span>
              <div className="hive-task-well">
                <p className="dag-detail-desc" style={{ margin: 0 }}>{selectedNode.instructions}</p>
              </div>
            </div>

            {selectedNode.errorSummary && (
              <div className="dag-error-box">
                <strong>Error:</strong> {selectedNode.errorSummary}
              </div>
            )}

            <div className="hive-insp-section">
              <span className="dag-detail-section-label">Scoped Files ({selectedNode.files.length})</span>
              <ul className="dag-file-list">
                {selectedNode.files.map((f) => (
                  <li key={f} className="dag-file-item mono">
                    <FileCode2 size={13} style={{ flexShrink: 0, color: 'var(--accent-text)' }} />
                    <span>{f}</span>
                  </li>
                ))}
              </ul>
            </div>

            {selectedNode.testClasses && selectedNode.testClasses.length > 0 && (
              <div className="hive-insp-section">
                <span className="dag-detail-section-label">Test Classes</span>
                <div className="dag-dep-chips">
                  {selectedNode.testClasses.map((tc) => (
                    <span key={tc} className="gate-pill">{tc}</span>
                  ))}
                </div>
              </div>
            )}

            {(selectedNode.deps.length > 0 || dependentsOfSelected.length > 0) && (
              <div className="hive-insp-section">
                <span className="dag-detail-section-label">Connected Handoffs</span>
                <div className="hive-handoffs-list">
                  {selectedNode.deps.map((depId) => (
                    <button
                      key={`in-${depId}`}
                      type="button"
                      className="hive-handoff-row"
                      onClick={() => onSelectId(depId)}
                    >
                      <ArrowDownLeft size={13} style={{ color: 'var(--accent-text)', flexShrink: 0 }} />
                      <span className="mono">{depId}</span>
                      <span className="hive-handoff-dir">input</span>
                    </button>
                  ))}
                  {dependentsOfSelected.map((d) => (
                    <button
                      key={`out-${d.id}`}
                      type="button"
                      className="hive-handoff-row"
                      onClick={() => onSelectId(d.id)}
                    >
                      <ArrowUpRight size={13} style={{ color: 'var(--status-success-text)', flexShrink: 0 }} />
                      <span className="mono">{d.id}</span>
                      <span className="hive-handoff-dir">output</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {selectedTools.length > 0 && (
              <div className="hive-insp-section">
                <span className="dag-detail-section-label">Recent Tool Activity</span>
                <div className="dag-tool-mini-list">
                  {selectedTools.slice(-4).map((t, idx) => (
                    <div key={idx} className="dag-tool-mini-row">
                      <Wrench size={12} style={{ flexShrink: 0 }} />
                      <span className="mono">{t.toolName}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="hive-insp-footer">
              <button
                type="button"
                className={`btn-secondary btn-sm btn-with-icon${highlightNeighbors ? ' active' : ''}`}
                style={{
                  width: '100%',
                  justifyContent: 'center',
                  borderColor: highlightNeighbors ? 'var(--accent)' : undefined,
                  color: highlightNeighbors ? 'var(--accent-text)' : undefined,
                }}
                onClick={() => setHighlightNeighbors((v) => !v)}
              >
                <Crosshair size={14} />
                <span>{highlightNeighbors ? 'Showing All Nodes' : 'Highlight Neighbors'}</span>
              </button>
            </div>
          </aside>
        )}
      </section>

      {/* Bottom Live-Handoff / Progress Stream Footer */}
      <footer className="hive-stream-footer">
        <div className="hive-stream-label">
          <Bolt size={15} style={{ color: 'var(--accent-text)' }} />
          <span>Swarm Progress</span>
        </div>
        <div className="hive-stream-progress">
          <div className="swarm-progress-bar" style={{ flex: 1 }}>
            <div className="swarm-seg-passed" style={{ width: `${pctPassed}%` }} />
            <div className="swarm-seg-running" style={{ width: `${pctRunning}%` }} />
            <div className="swarm-seg-failed" style={{ width: `${pctFailed}%` }} />
          </div>
          <span className="mono" style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
            {counts.passed}/{counts.total} passed ({Math.round(pctPassed)}%)
          </span>
        </div>
      </footer>
    </div>
  );
};
