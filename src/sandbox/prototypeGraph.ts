// Reads the prototype on the current Figma page: frames, reactions,
// transitions, smart-animate layer motion, and the paths an export can follow.
// Runs in the plugin sandbox (uses the figma API) and holds no plugin state.
import {
  buildLayerKeys,
  matchSmartAnimateLayers,
  normalizeLayerName,
  scaleBounds,
  type LayerBounds,
  type LayerSnapshot,
  type SmartAnimateLayerMotion,
} from '../smartAnimateMatcher';
import { getRecommendedPathId } from '../uiModel';
import type { ProtoVidExportSettings } from './exportSettings';

// These are diagnostics and enumeration safeguards, not export limits. A
// selected long path remains exportable; the UI can use the preflight message
// to suggest splitting it or choosing 720p before a costly encode fails.
const LONG_PATH_FRAME_THRESHOLD = 25;
const RECOMMENDED_MAX_PATH_FRAMES = 50;
const MAX_ENUMERATED_PROTOTYPE_PATHS = 100;

// Screen-level transition metadata read from a prototype reaction. Used by the
// encoder to synthesize transition effects (fade/slide) and best-effort
// layer-level motion between frames.
export interface TransitionMeta {
  type: string;        // Figma transition type, e.g. DISSOLVE, MOVE_IN, PUSH
  direction?: string;  // LEFT | RIGHT | TOP | BOTTOM for directional transitions
  duration: number;    // seconds
  easing: string;      // Figma easing type, e.g. EASE_OUT
  smartAnimateLayers?: SmartAnimateLayerMotion[] | null;
}

export interface PrototypeFrame {
  nodeId: string;
  nodeName: string;
  imageData: Uint8Array;
  width: number;
  height: number;
  exportScale: number;
  layers: LayerSnapshot[];
  // Transition from the previous frame in the emitted sequence into this frame.
  transitionIn?: TransitionMeta | null;
}

export interface PrototypeGraph {
  edges: Map<string, Set<string>>;
  allFrameIds: Set<string>;
  transitions: Map<string, Map<string, TransitionMeta>>;
}

export type PrototypePathTruncationReason = 'cycle';

export interface PrototypePathPreflight {
  frameCount: number;
  estimatedDuration: number;
  maxRecommendedFrames: number;
  // `selected` means that the chosen output quality is reasonable for the
  // path length. Long paths recommend the more reliable 720p fallback, but
  // are never blocked solely due to their size.
  recommendedQuality: 'selected' | '720p';
  status: 'ready' | 'long_path' | 'split_recommended';
  message: string | null;
}

/**
 * Serializable path metadata sent to the UI. `frameIds` are intentionally
 * retained so the UI can render an order preview without needing another
 * plugin round trip; the export handler still reconstructs and validates the
 * path against the current Figma graph.
 */
export interface PrototypePathDescriptor {
  id: string;
  frameIds: string[];
  frameCount: number;
  startNodeId: string;
  endNodeId: string;
  startNodeName: string | null;
  endNodeName: string | null;
  label: string;
  estimatedDuration: number;
  preflight: PrototypePathPreflight;
  truncated: boolean;
  truncationReason: PrototypePathTruncationReason | null;
}

export interface PrototypePathCatalog {
  paths: PrototypePathDescriptor[];
  pathSelectionRequired: boolean;
  defaultPathId: string | null;
  pathEnumerationTruncated: boolean;
}

export interface ResolvedPrototypePath {
  graph: PrototypeGraph;
  catalog: PrototypePathCatalog;
  path: PrototypePathDescriptor;
  selectionSource: 'automatic_single_path' | 'automatic_recommended_path' | 'selected_path_id' | 'selected_frame_ids';
}

// Helper: Check if a node type can be exported as a prototype frame
export function isExportableFrame(node: BaseNode): boolean {
  return node.type === 'FRAME' || node.type === 'COMPONENT' || node.type === 'COMPONENT_SET';
}

// Helper: Extract navigation targets (destination + transition) from a reaction
export function extractNavigations(reaction: any): Array<{ destinationId: string; transition: any }> {
  const navs: Array<{ destinationId: string; transition: any }> = [];
  const collect = (action: any) => {
    if (action && action.type === 'NODE' && action.destinationId) {
      navs.push({ destinationId: action.destinationId, transition: action.transition || null });
    }
  };
  if (Array.isArray(reaction.actions)) {
    for (const action of reaction.actions) collect(action);
  }
  collect(reaction.action);
  return navs;
}

// Helper: Extract destination node IDs from a reaction
export function extractDestinationIds(reaction: any): string[] {
  return extractNavigations(reaction).map(nav => nav.destinationId);
}

// Helper: Normalize a Figma transition into the minimal, serializable shape the
// encoder needs. Returns null when no usable transition is present.
export function normalizeTransition(transition: any): TransitionMeta | null {
  if (!transition || typeof transition.type !== 'string') return null;
  return {
    type: transition.type,
    direction: typeof transition.direction === 'string' ? transition.direction : undefined,
    duration: typeof transition.duration === 'number' ? transition.duration : 0.3,
    easing: transition.easing && typeof transition.easing.type === 'string'
      ? transition.easing.type
      : 'EASE_OUT',
  };
}

export function getNodeBounds(node: SceneNode): LayerBounds | null {
  const bbox = (node as any).absoluteBoundingBox;
  if (bbox && typeof bbox.x === 'number' && typeof bbox.y === 'number' &&
      typeof bbox.width === 'number' && typeof bbox.height === 'number' &&
      bbox.width > 0 && bbox.height > 0) {
    return { x: bbox.x, y: bbox.y, width: bbox.width, height: bbox.height };
  }

  if (typeof (node as any).x === 'number' && typeof (node as any).y === 'number' &&
      typeof (node as any).width === 'number' && typeof (node as any).height === 'number' &&
      (node as any).width > 0 && (node as any).height > 0) {
    return {
      x: (node as any).x,
      y: (node as any).y,
      width: (node as any).width,
      height: (node as any).height,
    };
  }

  return null;
}
export function snapshotSmartAnimateLayers(
  node: SceneNode,
  ancestry: Array<{ type: string; name: string; index: number }> = [],
  siblingIndex = 0,
  out: LayerSnapshot[] = []
): LayerSnapshot[] {
  if (!('visible' in node) || !node.visible) return out;

  const normalizedName = normalizeLayerName(node.name || node.type);
  const segment = { type: node.type, name: normalizedName, index: siblingIndex };
  const path = [...ancestry, segment];

  const children = 'children' in node ? ((node as any).children as SceneNode[]) : [];
  if (children && children.length > 0) {
    const siblingCounts = new Map<string, number>();
    for (const child of children) {
      const childName = normalizeLayerName(child.name || child.type);
      const childType = child.type;
      const siblingKey = `${childType}:${childName}`;
      const siblingIndex = siblingCounts.get(siblingKey) || 0;
      siblingCounts.set(siblingKey, siblingIndex + 1);
      snapshotSmartAnimateLayers(child, path, siblingIndex, out);
    }
    return out;
  }

  const bounds = getNodeBounds(node);
  if (!bounds) return out;

  const keys = buildLayerKeys(path);
  out.push({
    id: node.id,
    name: node.name,
    type: node.type,
    keyExact: keys.exact,
    keyLoose: keys.loose,
    keyLeaf: keys.leaf,
    keyParentExact: keys.parentExact,
    keyParentLoose: keys.parentLoose,
    depth: keys.depth,
    bounds,
    opacity: typeof (node as any).opacity === 'number' ? (node as any).opacity : 1,
    rotation: typeof (node as any).rotation === 'number' ? (node as any).rotation : 0,
    visible: true,
  });

  return out;
}

export async function exportNodeImage(nodeId: string, scale: number): Promise<Uint8Array | null> {
  const node = await figma.getNodeByIdAsync(nodeId);
  if (!node || !('exportAsync' in node)) return null;

  try {
    return await (node as any).exportAsync({
      format: 'PNG' as const,
      constraint: { type: 'SCALE' as const, value: scale }
    });
  } catch (_e) {
    return null;
  }
}

export async function buildSmartAnimateMotion(
  sourceFrame: PrototypeFrame,
  destinationFrame: PrototypeFrame
): Promise<SmartAnimateLayerMotion[]> {
  const source = matchSmartAnimateLayers(sourceFrame.layers, destinationFrame.layers);
  const motions: SmartAnimateLayerMotion[] = [];

  for (const pair of source.matched) {
    const [sourceImageData, destinationImageData] = await Promise.all([
      exportNodeImage(pair.source.id, sourceFrame.exportScale),
      exportNodeImage(pair.destination.id, destinationFrame.exportScale),
    ]);

    if (!sourceImageData || !destinationImageData) continue;

    motions.push({
      key: pair.source.keyLeaf || pair.source.keyExact,
      source: {
        id: pair.source.id,
        bounds: scaleBounds(pair.source.bounds, sourceFrame.exportScale),
        opacity: pair.source.opacity,
        rotation: pair.source.rotation,
        imageData: sourceImageData,
      },
      destination: {
        id: pair.destination.id,
        bounds: scaleBounds(pair.destination.bounds, destinationFrame.exportScale),
        opacity: pair.destination.opacity,
        rotation: pair.destination.rotation,
        imageData: destinationImageData,
      },
    });
  }

  for (const snapshot of source.sourceOnly) {
    const sourceImageData = await exportNodeImage(snapshot.id, sourceFrame.exportScale);
    if (!sourceImageData) continue;
    motions.push({
      key: snapshot.keyLeaf || snapshot.keyExact,
      source: {
        id: snapshot.id,
        bounds: scaleBounds(snapshot.bounds, sourceFrame.exportScale),
        opacity: snapshot.opacity,
        rotation: snapshot.rotation,
        imageData: sourceImageData,
      },
      destination: {
        id: '',
        bounds: scaleBounds(snapshot.bounds, sourceFrame.exportScale),
        opacity: 0,
        rotation: snapshot.rotation,
      },
    });
  }

  for (const snapshot of source.destinationOnly) {
    const destinationImageData = await exportNodeImage(snapshot.id, destinationFrame.exportScale);
    if (!destinationImageData) continue;
    motions.push({
      key: snapshot.keyLeaf || snapshot.keyExact,
      source: {
        id: '',
        bounds: scaleBounds(snapshot.bounds, destinationFrame.exportScale),
        opacity: 0,
        rotation: snapshot.rotation,
      },
      destination: {
        id: snapshot.id,
        bounds: scaleBounds(snapshot.bounds, destinationFrame.exportScale),
        opacity: snapshot.opacity,
        rotation: snapshot.rotation,
        imageData: destinationImageData,
      },
    });
  }

  return motions;
}

export async function enrichSmartAnimateTransitions(frames: PrototypeFrame[]) {
  for (let i = 1; i < frames.length; i++) {
    const transition = frames[i].transitionIn;
    if (!transition || transition.type !== 'SMART_ANIMATE') continue;

    const motions = await buildSmartAnimateMotion(frames[i - 1], frames[i]);
    if (motions.length > 0) {
      transition.smartAnimateLayers = motions;
    }
  }
}

export interface EnumeratedPrototypePath {
  frameIds: string[];
  truncated: boolean;
  truncationReason: PrototypePathTruncationReason | null;
}

export interface PrototypePathEnumeration {
  paths: EnumeratedPrototypePath[];
  pathEnumerationTruncated: boolean;
}

export interface PrototypePathResolutionFailure {
  errorMessage: string;
  catalog: PrototypePathCatalog;
  requiresSelection: boolean;
}

export function uniqueFrameIds(ids: string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const id of ids) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    unique.push(id);
  }
  return unique;
}

export function frameSequencesMatch(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

// The full escaped sequence is deliberate: it is stable across scans, has no
// collision risk, and lets a stale UI selection be detected without trusting
// client-provided frame order.
export function createPrototypePathId(frameIds: string[]): string {
  return `path:${frameIds.map(id => encodeURIComponent(id)).join('>')}`;
}

export function getPrototypePathPreflight(frameCount: number): PrototypePathPreflight {
  const estimatedDuration = frameCount * 2;
  if (frameCount >= RECOMMENDED_MAX_PATH_FRAMES) {
    return {
      frameCount,
      estimatedDuration,
      maxRecommendedFrames: RECOMMENDED_MAX_PATH_FRAMES,
      recommendedQuality: '720p',
      status: 'split_recommended',
      message: `This path has ${frameCount} frames. For a more reliable export, split it into shorter paths or use 720p.`,
    };
  }

  if (frameCount >= LONG_PATH_FRAME_THRESHOLD) {
    return {
      frameCount,
      estimatedDuration,
      maxRecommendedFrames: RECOMMENDED_MAX_PATH_FRAMES,
      recommendedQuality: '720p',
      status: 'long_path',
      message: `This path has ${frameCount} frames. 720p is recommended for the most reliable delivery.`,
    };
  }

  return {
    frameCount,
    estimatedDuration,
    maxRecommendedFrames: RECOMMENDED_MAX_PATH_FRAMES,
    recommendedQuality: 'selected',
    status: 'ready',
    message: null,
  };
}

export function getPrototypePathLabel(
  startNodeName: string | null,
  endNodeName: string | null,
  frameCount: number,
  index: number
): string {
  const start = startNodeName || 'Start';
  const end = endNodeName || 'End';
  return `Path ${index + 1}: ${start} → ${end} · ${frameCount} ${frameCount === 1 ? 'frame' : 'frames'}`;
}

export function enumeratePrototypePaths(
  graph: PrototypeGraph,
  startFrameIds: string[]
): PrototypePathEnumeration {
  const paths: EnumeratedPrototypePath[] = [];
  let pathLimitReached = false;

  const addPath = (path: EnumeratedPrototypePath): boolean => {
    if (paths.length >= MAX_ENUMERATED_PROTOTYPE_PATHS) {
      pathLimitReached = true;
      return false;
    }
    paths.push(path);
    return true;
  };

  const visit = (frameId: string, frameIds: string[], ancestors: Set<string>) => {
    if (paths.length >= MAX_ENUMERATED_PROTOTYPE_PATHS) {
      pathLimitReached = true;
      return;
    }

    const destinations = Array.from(graph.edges.get(frameId) || []);
    if (destinations.length === 0) {
      addPath({ frameIds, truncated: false, truncationReason: null });
      return;
    }

    for (const destinationId of destinations) {
      if (ancestors.has(destinationId)) {
        // Include the closing edge exactly once. That keeps the emitted
        // sequence valid (A → B → A), while never walking a prototype loop
        // indefinitely.
        addPath({
          frameIds: [...frameIds, destinationId],
          truncated: true,
          truncationReason: 'cycle',
        });
        continue;
      }

      const nextAncestors = new Set(ancestors);
      nextAncestors.add(destinationId);
      visit(destinationId, [...frameIds, destinationId], nextAncestors);
    }
  };

  for (const startFrameId of uniqueFrameIds(startFrameIds)) {
    if (paths.length >= MAX_ENUMERATED_PROTOTYPE_PATHS) {
      pathLimitReached = true;
      break;
    }
    visit(startFrameId, [startFrameId], new Set([startFrameId]));
  }

  return {
    paths,
    // A cycle is represented by a finite, valid path and does not mean the
    // catalog is incomplete. Only the branching-path safeguard does.
    pathEnumerationTruncated: pathLimitReached,
  };
}

export function getRootPrototypeFrameIds(graph: PrototypeGraph): string[] {
  const incoming = new Set<string>();
  for (const destinations of graph.edges.values()) {
    for (const destinationId of destinations) incoming.add(destinationId);
  }
  return Array.from(graph.allFrameIds).filter(frameId => !incoming.has(frameId));
}

export async function getConfiguredPrototypeStartFrameIds(): Promise<string[]> {
  const starts: string[] = [];
  const flowStartingPoints = figma.currentPage.flowStartingPoints || [];
  for (const flow of flowStartingPoints) {
    const node = await figma.getNodeByIdAsync(flow.nodeId);
    if (node && isExportableFrame(node)) starts.push(node.id);
  }
  return uniqueFrameIds(starts);
}

/**
 * Flow starting points that lead somewhere. A start with no outgoing connection
 * is a lone frame, not a walkthrough, and must not hide the connect step.
 */
export async function getConnectedPrototypeStartFrameIds(graph: PrototypeGraph): Promise<string[]> {
  return (await getConfiguredPrototypeStartFrameIds()).filter(frameId => graph.edges.has(frameId));
}

export async function getPrototypePathStartFrameIds(graph: PrototypeGraph): Promise<string[]> {
  const configuredStarts = await getConnectedPrototypeStartFrameIds(graph);
  const rootStarts = getRootPrototypeFrameIds(graph);
  const candidates = uniqueFrameIds([...configuredStarts, ...rootStarts]);
  if (candidates.length > 0) return candidates;

  // A graph made entirely of back-links has no root. Any connected frame is a
  // valid finite starting point; the cycle guard above keeps its preview safe.
  return uniqueFrameIds([...graph.edges.keys(), ...graph.allFrameIds]);
}

export function createPrototypePathDescriptor(
  enumeratedPath: EnumeratedPrototypePath,
  index: number,
  frameNames: Map<string, string>
): PrototypePathDescriptor {
  const { frameIds } = enumeratedPath;
  const startNodeId = frameIds[0];
  const endNodeId = frameIds[frameIds.length - 1];
  const startNodeName = frameNames.get(startNodeId) || null;
  const endNodeName = frameNames.get(endNodeId) || null;
  const frameCount = frameIds.length;
  return {
    id: createPrototypePathId(frameIds),
    frameIds: [...frameIds],
    frameCount,
    startNodeId,
    endNodeId,
    startNodeName,
    endNodeName,
    label: getPrototypePathLabel(startNodeName, endNodeName, frameCount, index),
    estimatedDuration: frameCount * 2,
    preflight: getPrototypePathPreflight(frameCount),
    truncated: enumeratedPath.truncated,
    truncationReason: enumeratedPath.truncationReason,
  };
}

export async function buildPrototypePathCatalog(
  graph: PrototypeGraph,
  frameNames: Map<string, string> = new Map<string, string>(),
  startFrameIds?: string[]
): Promise<PrototypePathCatalog> {
  const starts = startFrameIds ?? await getPrototypePathStartFrameIds(graph);
  const enumeration = enumeratePrototypePaths(graph, starts);
  const paths = enumeration.paths.map((path, index) =>
    createPrototypePathDescriptor(path, index, frameNames)
  );
  // Every route stays selectable, but the default respects the flow starting
  // points set in Figma. Without any, it considers every route.
  const flowStarts = new Set(await getConnectedPrototypeStartFrameIds(graph));
  const flowPaths = paths.filter(path => path.startNodeId !== null && flowStarts.has(path.startNodeId));

  return {
    paths,
    pathSelectionRequired: paths.length > 1,
    // Even when enumeration reaches the safety cap, every emitted candidate
    // has already been validated as a connected route. Pick the most
    // complete reliable candidate so large branching prototypes can reach first value
    // without forcing a manual route decision. Keep the truncation flag so the
    // UI can explain that alternatives may not all be listed.
    defaultPathId: getRecommendedPathId((flowPaths.length > 0 ? flowPaths : paths).map(path => ({
      id: path.id,
      frameCount: path.frameCount,
      preflightStatus: path.preflight.status,
      truncated: path.truncated,
    }))),
    pathEnumerationTruncated: enumeration.pathEnumerationTruncated,
  };
}

export function getCatalogFrameIds(graph: PrototypeGraph, catalog: PrototypePathCatalog): string[] {
  const frameIds = new Set<string>(graph.allFrameIds);
  for (const path of catalog.paths) {
    for (const frameId of path.frameIds) frameIds.add(frameId);
  }
  return Array.from(frameIds);
}

export async function collectPrototypeFrameSummaries(frameIds: string[]): Promise<{
  frames: Array<{ id: string; name: string; width: number; height: number }>;
  frameNames: Map<string, string>;
}> {
  const frames: Array<{ id: string; name: string; width: number; height: number }> = [];
  const frameNames = new Map<string, string>();
  for (const id of uniqueFrameIds(frameIds)) {
    const node = await figma.getNodeByIdAsync(id);
    if (!node || !isExportableFrame(node)) continue;
    const frame = node as FrameNode;
    frames.push({
      id: frame.id,
      name: frame.name,
      width: frame.width,
      height: frame.height,
    });
    frameNames.set(frame.id, frame.name);
  }
  return { frames, frameNames };
}

export function hasValidAdjacentPrototypeFrames(frameIds: string[], graph: PrototypeGraph): boolean {
  if (frameIds.length === 0) return false;
  for (let index = 1; index < frameIds.length; index++) {
    if (!graph.edges.get(frameIds[index - 1])?.has(frameIds[index])) return false;
  }
  return true;
}

export function getSelectedPathFrameIds(settings: ProtoVidExportSettings): string[] | null | undefined {
  if (settings.selectedPathFrameIds === undefined) return undefined;
  if (!Array.isArray(settings.selectedPathFrameIds) || settings.selectedPathFrameIds.length === 0) {
    return null;
  }
  const frameIds = settings.selectedPathFrameIds;
  return frameIds.every(frameId => typeof frameId === 'string' && frameId.length > 0)
    ? [...frameIds]
    : null;
}

export async function resolvePrototypePathForExport(
  settings: ProtoVidExportSettings
): Promise<ResolvedPrototypePath | PrototypePathResolutionFailure> {
  const graph = await buildPrototypeGraph();
  const catalog = await buildPrototypePathCatalog(graph);
  if (catalog.paths.length === 0) {
    return {
      errorMessage: 'No connected prototype path found. Set up prototype connections, then scan again.',
      catalog,
      requiresSelection: false,
    };
  }

  const selectedPathId = typeof settings.selectedPathId === 'string'
    ? settings.selectedPathId.trim()
    : '';
  if (settings.selectedPathId !== undefined && !selectedPathId) {
    return {
      errorMessage: 'The selected prototype path is invalid. Scan again and choose a path.',
      catalog,
      requiresSelection: true,
    };
  }

  const selectedFrameIds = getSelectedPathFrameIds(settings);
  if (selectedFrameIds === null) {
    return {
      errorMessage: 'The selected prototype path is invalid. Scan again and choose a path.',
      catalog,
      requiresSelection: true,
    };
  }

  if (selectedPathId) {
    const path = catalog.paths.find(candidate => candidate.id === selectedPathId);
    if (!path || !hasValidAdjacentPrototypeFrames(path.frameIds, graph)) {
      return {
        errorMessage: 'This prototype path changed since it was scanned. Scan again and choose a current path.',
        catalog,
        requiresSelection: true,
      };
    }
    if (selectedFrameIds && !frameSequencesMatch(path.frameIds, selectedFrameIds)) {
      return {
        errorMessage: 'The selected prototype path no longer matches its frame order. Scan again and choose a path.',
        catalog,
        requiresSelection: true,
      };
    }
    return { graph, catalog, path, selectionSource: 'selected_path_id' };
  }

  if (selectedFrameIds) {
    const path = catalog.paths.find(candidate => frameSequencesMatch(candidate.frameIds, selectedFrameIds));
    if (!path || !hasValidAdjacentPrototypeFrames(path.frameIds, graph)) {
      return {
        errorMessage: 'The selected frame order is no longer a connected prototype path. Scan again and choose a path.',
        catalog,
        requiresSelection: true,
      };
    }
    return { graph, catalog, path, selectionSource: 'selected_frame_ids' };
  }

  if (!catalog.defaultPathId) {
    return {
      errorMessage: catalog.pathEnumerationTruncated
        ? 'This prototype has many possible paths. Scan again and choose the exact path to export.'
        : 'This prototype branches into multiple paths. Scan again and choose the path to export.',
      catalog,
      requiresSelection: true,
    };
  }

  const path = catalog.paths.find(candidate => candidate.id === catalog.defaultPathId);
  if (!path) {
    return {
      errorMessage: 'No recommended prototype path is available. Scan again and choose a path.',
      catalog,
      requiresSelection: true,
    };
  }
  if (!hasValidAdjacentPrototypeFrames(path.frameIds, graph)) {
    return {
      errorMessage: 'The detected prototype path is no longer connected. Scan again and choose a path.',
      catalog,
      requiresSelection: true,
    };
  }
  return {
    graph,
    catalog,
    path,
    selectionSource: catalog.pathSelectionRequired ? 'automatic_recommended_path' : 'automatic_single_path',
  };
}

// Build prototype graph
export async function buildPrototypeGraph(): Promise<PrototypeGraph> {
  const edges = new Map<string, Set<string>>();
  const allFrameIds = new Set<string>();
  // sourceFrameId -> destFrameId -> transition
  const transitions = new Map<string, Map<string, TransitionMeta>>();

  async function walkNode(node: SceneNode, sourceFrameId: string) {
    if ('reactions' in node && node.reactions && node.reactions.length > 0) {
      for (const reaction of node.reactions) {
        for (const nav of extractNavigations(reaction)) {
          const destNode = await figma.getNodeByIdAsync(nav.destinationId);
          if (destNode && isExportableFrame(destNode)) {
            if (!edges.has(sourceFrameId)) edges.set(sourceFrameId, new Set());
            edges.get(sourceFrameId)!.add(nav.destinationId);
            allFrameIds.add(nav.destinationId);

            const meta = normalizeTransition(nav.transition);
            if (meta) {
              if (!transitions.has(sourceFrameId)) transitions.set(sourceFrameId, new Map());
              transitions.get(sourceFrameId)!.set(nav.destinationId, meta);
            }
          }
        }
      }
    }
    if ('children' in node) {
      for (const child of (node as any).children) {
        await walkNode(child, sourceFrameId);
      }
    }
  }

  for (const topNode of figma.currentPage.children) {
    if (isExportableFrame(topNode)) {
      await walkNode(topNode as SceneNode, topNode.id);
    }
  }

  for (const sourceId of edges.keys()) {
    allFrameIds.add(sourceId);
  }

  return { edges, allFrameIds, transitions };
}

// Capture exactly one validated path. If one frame cannot be exported, abort
// rather than skipping it: skipping would make the frames on either side look
// adjacent even though no prototype interaction connects them.
export async function capturePrototypeFrames(
  frameIds: string[],
  settings: ProtoVidExportSettings,
  graph: PrototypeGraph
): Promise<PrototypeFrame[]> {
  if (!hasValidAdjacentPrototypeFrames(frameIds, graph)) {
    throw new Error('The selected frame order is not a connected prototype path. Scan again and choose a path.');
  }

  const frames: PrototypeFrame[] = [];

  const resolutionMap = {
    '720p': { width: 1280, height: 720 },
    '1080p': { width: 1920, height: 1080 },
    '4K': { width: 3840, height: 2160 }
  };
  const targetRes = resolutionMap[settings.resolution];
  const totalFrames = Math.max(frameIds.length, 1);

  for (let index = 0; index < frameIds.length; index++) {
    const frameId = frameIds[index];
    const node = await figma.getNodeByIdAsync(frameId);
    if (!node || !isExportableFrame(node)) {
      throw new Error('One of the selected frames no longer exists. Scan again and choose a current path.');
    }
    const frame = node as FrameNode;

    try {
      const scale = Math.min(calculateScale(frame, targetRes), 4);
      const imageData = await frame.exportAsync({
        format: 'PNG' as const,
        constraint: { type: 'SCALE' as const, value: scale }
      });
      const layers = snapshotSmartAnimateLayers(frame);

      const previousFrameId = index > 0 ? frameIds[index - 1] : null;
      if (previousFrameId && !graph.edges.get(previousFrameId)?.has(frame.id)) {
        throw new Error('The selected frame order is no longer connected. Scan again and choose a path.');
      }
      const transitionIn = previousFrameId
        ? (graph.transitions.get(previousFrameId)?.get(frame.id) ?? null)
        : null;

      frames.push({
        nodeId: frame.id,
        nodeName: frame.name,
        imageData,
        width: Math.round(frame.width * scale),
        height: Math.round(frame.height * scale),
        exportScale: scale,
        layers,
        transitionIn
      });

      figma.ui.postMessage({
        type: 'progress',
        data: {
          stage: 'capturing',
          percent: Math.min(60, 20 + (frames.length * 40 / totalFrames))
        }
      });
    } catch (error) {
      console.error('Failed to export frame ' + frame.name + ':', error);
      const detail = error instanceof Error && error.message
        ? ` ${error.message}`
        : '';
      throw new Error(`Could not capture "${frame.name}" from the selected path.${detail}`);
    }
  }

  figma.ui.postMessage({
    type: 'progress',
    data: { stage: 'rendering', percent: 25 }
  });
  await enrichSmartAnimateTransitions(frames);
  figma.ui.postMessage({
    type: 'progress',
    data: { stage: 'rendering', percent: 55 }
  });
  return frames;
}

export function calculateScale(frame: FrameNode, targetRes: { width: number; height: number }): number {
  const scaleX = targetRes.width / frame.width;
  const scaleY = targetRes.height / frame.height;
  return Math.min(scaleX, scaleY);
}

export function analyzePrototypeFlow(
  frames: Array<{ id: string; width?: number; height?: number }>,
  hasTransitions: boolean,
  pathCatalog: PrototypePathCatalog
) {
  const maxPathFrameCount = pathCatalog.paths.reduce(
    (max, path) => Math.max(max, path.frameCount),
    0
  );
  const dimensionSignatures = new Set(
    frames
      .filter(frame => typeof frame.width === 'number' && typeof frame.height === 'number')
      .map(frame => `${Math.round(frame.width!)}x${Math.round(frame.height!)}`)
  );
  return {
    totalFrames: frames.length,
    estimatedDuration: frames.length * 2,
    hasTransitions,
    pathCount: pathCatalog.paths.length,
    pathSelectionRequired: pathCatalog.pathSelectionRequired,
    defaultPathId: pathCatalog.defaultPathId,
    maxPathFrameCount,
    pathEnumerationTruncated: pathCatalog.pathEnumerationTruncated,
    mixedDimensions: dimensionSignatures.size > 1,
  };
}
