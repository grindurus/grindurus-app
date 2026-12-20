import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { ArrowRight, Repeat } from 'lucide-react'
import {
  Background,
  BaseEdge,
  EdgeLabelRenderer,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  getNodesBounds,
  getSmoothStepPath,
  getStraightPath,
  type Edge,
  type EdgeProps,
  type EdgeTypes,
  type Node,
  type NodeTypes,
  type ReactFlowInstance,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import './GraiTokenFlowDiagram.css'

type FlowVariant = 'user' | 'grai' | 'senior' | 'junior' | 'custody' | 'treasury' | 'aggregator'

type GraiFlowNodeData = {
  label: string
  variant: FlowVariant
}

type FlowDiagramConfig = {
  id: string
  title: string
  kicker?: string
  description: string[]
  conditions?: string[]
  group: 'core' | 'exit'
  height: number
  fitPadding?: number
  centerInPane?: boolean
  paneOffsetY?: number
  fullWidth?: boolean
  nodes: Node<GraiFlowNodeData>[]
  edges: Edge[]
}

type FlowRailStep = {
  key: string
  index: string | null
  action: string
  from: GraiFlowNodeData
  to: GraiFlowNodeData
  selfLoop: boolean
}

const edgeDefaults = {
  type: 'graiFlow' as const,
  markerEnd: { type: MarkerType.ArrowClosed, color: '#ff69b4', width: 20, height: 20 },
  style: { stroke: '#ff69b4', strokeWidth: 2.4, opacity: 0.95 },
  zIndex: 2,
}

const FLOW_CANVAS_HEIGHT = 150
const FLOW_FIT_PADDING = 0.34
const FLOW_FIXED_ZOOM = 1.14

function centerFlowInPane(
  instance: ReactFlowInstance<Node<GraiFlowNodeData>, Edge>,
  container: HTMLDivElement,
  zoom: number,
  offsetY = 0,
) {
  const bounds = getNodesBounds(instance.getNodes())
  const x = (container.clientWidth - bounds.width * zoom) / 2 - bounds.x * zoom
  const y = (container.clientHeight - bounds.height * zoom) / 2 - bounds.y * zoom + offsetY
  instance.setViewport({ x, y, zoom })
}

const FLOW_DIAGRAMS: FlowDiagramConfig[] = [
  {
    id: 'mint',
    title: 'Mint',
    group: 'core',
    description: [
      'Deposit assets to mint GRAI at book value.',
      'Deposited capital is held in Grinders custody.',
      'Grinders run strategies to generate yield for the protocol.',
    ],
    height: FLOW_CANVAS_HEIGHT,
    nodes: [
      { id: 'user', type: 'graiFlow', position: { x: 0, y: 50 }, data: { label: 'User', variant: 'user' } },
      { id: 'grai', type: 'graiFlow', position: { x: 122, y: 50 }, data: { label: 'GRAI', variant: 'grai' } },
      { id: 'grinders', type: 'graiFlow', position: { x: 262, y: 50 }, data: { label: 'Grinders', variant: 'custody' } },
    ],
    edges: [
      {
        id: 'mint-deposit',
        source: 'user',
        target: 'grai',
        sourceHandle: 'bottom-out',
        targetHandle: 'bottom-in',
        label: '1. deposit',
        data: { labelAlong: 0.5 },
        ...edgeDefaults,
      },
      {
        id: 'mint-to-grinders',
        source: 'grai',
        target: 'grinders',
        sourceHandle: 'right',
        targetHandle: 'left',
        label: '2. transfer',
        data: { straight: true, labelAlong: 0.5, labelAbove: true },
        ...edgeDefaults,
      },
      {
        id: 'mint-to-user',
        source: 'grai',
        target: 'user',
        sourceHandle: 'top-out',
        targetHandle: 'top',
        label: '3. mint',
        data: { labelAlong: 0.52 },
        ...edgeDefaults,
      },
    ],
  },
  {
    id: 'allocate',
    title: 'Allocate',
    group: 'core',
    description: ['The protocol allocates from Grinders to grinder custodies.'],
    height: FLOW_CANVAS_HEIGHT,
    nodes: [
      { id: 'grinders', type: 'graiFlow', position: { x: 0, y: 34 }, data: { label: 'Grinders', variant: 'custody' } },
      { id: 'custody', type: 'graiFlow', position: { x: 210, y: 34 }, data: { label: 'Grinder Custodian X', variant: 'custody' } },
    ],
    edges: [
      {
        id: 'allocate',
        source: 'grinders',
        target: 'custody',
        sourceHandle: 'right',
        targetHandle: 'left',
        label: 'allocate',
        data: { straight: true, labelAlong: 0.5, labelAbove: true },
        ...edgeDefaults,
      },
    ],
  },
  {
    id: 'decision',
    title: 'Strategy',
    group: 'core',
    description: [
      'Each grinder independently decides whether to buy, sell or hold assets with aim to make yield on market price volatility.',
    ],
    height: 190,
    fitPadding: 0.28,
    centerInPane: true,
    paneOffsetY: 14,
    nodes: [
      { id: 'custody', type: 'graiFlow', position: { x: 100, y: 58 }, data: { label: 'Grinder Custodian X', variant: 'custody' } },
    ],
    edges: [
      {
        id: 'make-decision',
        source: 'custody',
        target: 'custody',
        sourceHandle: 'left-out',
        targetHandle: 'right-in',
        label: 'make decision',
        data: { selfLoop: true, loopSide: 'top', loopOffset: 34, labelAbove: true, labelOffsetY: 4, labelNowrap: true },
        ...edgeDefaults,
      },
    ],
  },
  {
    id: 'swap',
    title: 'Swap',
    group: 'core',
    description: [
      'Grinder Custodian X submits a swap intent to Swap Aggregator.',
      'Executed swaps are settled back into custody.',
    ],
    height: 190,
    fitPadding: 0.24,
    centerInPane: true,
    nodes: [
      { id: 'custody', type: 'graiFlow', position: { x: 0, y: 58 }, data: { label: 'Grinder Custodian X', variant: 'custody' } },
      {
        id: 'aggregator',
        type: 'graiFlow',
        position: { x: 230, y: 58 },
        data: { label: 'Swap Aggregator', variant: 'aggregator' },
      },
    ],
    edges: [
      {
        id: 'swap-intent',
        source: 'custody',
        target: 'aggregator',
        sourceHandle: 'top-out',
        targetHandle: 'top',
        label: '1. swap intent',
        data: { labelAlong: 0.5, labelBelow: true, labelOffsetY: -18, stepOffset: 34, labelNowrap: true },
        ...edgeDefaults,
      },
      {
        id: 'swap-execution',
        source: 'aggregator',
        target: 'custody',
        sourceHandle: 'bottom-out',
        targetHandle: 'bottom-in',
        label: '2. swap execution',
        data: { labelAlong: 0.5, labelAbove: true, labelOffsetY: 18, stepOffset: 34, labelNowrap: true },
        ...edgeDefaults,
      },
    ],
  },
  {
    id: 'distribute',
    title: 'Distribute',
    group: 'core',
    description: [
      'Generated yield is sent back to GRAI.',
      'Treasury receives gross profit for distribution between protocol and affiliates.',
    ],
    height: FLOW_CANVAS_HEIGHT,
    nodes: [
      { id: 'custody', type: 'graiFlow', position: { x: 0, y: 30 }, data: { label: 'Grinder Custodian X', variant: 'custody' } },
      { id: 'grai', type: 'graiFlow', position: { x: 228, y: 4 }, data: { label: 'GRAI', variant: 'grai' } },
      { id: 'treasury', type: 'graiFlow', position: { x: 228, y: 64 }, data: { label: 'Treasury', variant: 'treasury' } },
    ],
    edges: [
      {
        id: 'distribute-grai',
        source: 'custody',
        target: 'grai',
        sourceHandle: 'right-top',
        targetHandle: 'left',
        label: 'DIVIDENDS',
        data: { straight: true, labelAlong: 0.5, labelAbove: true },
        ...edgeDefaults,
      },
      {
        id: 'distribute-treasury',
        source: 'custody',
        target: 'treasury',
        sourceHandle: 'right-bottom',
        targetHandle: 'left',
        label: 'GROSS PROFIT',
        data: { straight: true, labelAlong: 0.5, labelBelow: true },
        ...edgeDefaults,
      },
    ],
  },
  {
    id: 'claim',
    title: 'Claim',
    group: 'core',
    description: [
      'Claimable balances come from distributed yield to User.',
      'User or a third party can claim accrued yield dividends on behalf of User.',
    ],
    height: FLOW_CANVAS_HEIGHT,
    nodes: [
      { id: 'user', type: 'graiFlow', position: { x: 0, y: 50 }, data: { label: 'User', variant: 'user' } },
      { id: 'grai', type: 'graiFlow', position: { x: 210, y: 50 }, data: { label: 'GRAI', variant: 'grai' } },
    ],
    edges: [
      {
        id: 'claim-yield',
        source: 'grai',
        target: 'user',
        sourceHandle: 'left-out',
        targetHandle: 'right-in',
        label: 'dividend',
        data: { straight: true, labelAlong: 0.5, labelAbove: true },
        ...edgeDefaults,
      },
    ],
  },
  {
    id: 'vote',
    title: 'Vote',
    kicker: 'Exit option 1',
    group: 'exit',
    description: [
      'If user wants to exit from GRAI, user votes and briber will pay user the fair amount of voted GRAI.',
    ],
    height: FLOW_CANVAS_HEIGHT,
    nodes: [
      { id: 'user', type: 'graiFlow', position: { x: 0, y: 50 }, data: { label: 'User', variant: 'user' } },
      { id: 'grai', type: 'graiFlow', position: { x: 140, y: 50 }, data: { label: 'GRAI', variant: 'grai' } },
      { id: 'briber', type: 'graiFlow', position: { x: 280, y: 50 }, data: { label: 'Briber', variant: 'senior' } },
    ],
    edges: [
      {
        id: 'vote-cast',
        source: 'user',
        target: 'grai',
        sourceHandle: 'right',
        targetHandle: 'left',
        label: '1. vote',
        data: { straight: true, labelAlong: 0.5, labelAbove: true },
        ...edgeDefaults,
      },
      {
        id: 'vote-pay',
        source: 'briber',
        target: 'user',
        sourceHandle: 'top-out',
        targetHandle: 'top',
        label: '2. pay X settlement asset to user',
        data: { labelAlong: 0.48, labelAbove: true, labelNowrap: true, labelOffsetY: -4 },
        ...edgeDefaults,
      },
      {
        id: 'vote-send-grai',
        source: 'grai',
        target: 'briber',
        sourceHandle: 'right',
        targetHandle: 'left',
        label: '3. send GRAI to Briber',
        data: { straight: true, labelAlong: 0.5, labelBelow: true, labelNowrap: true },
        ...edgeDefaults,
      },
    ],
  },
  {
    id: 'liquidate-redeem',
    title: 'Liquidate & Redeem',
    kicker: 'Exit option 2',
    group: 'exit',
    description: [
      'Liquidation needs two conditions:',
      'Anyone can submit the liquidation transaction.',
      'After the liquidation period, users burn GRAI to redeem a pro-rata share of vault reserves.',
    ],
    conditions: ['vote quorum', 'Grinders health check fails'],
    height: 190,
    fitPadding: 0.26,
    centerInPane: true,
    paneOffsetY: 8,
    nodes: [
      { id: 'quorum', type: 'graiFlow', position: { x: 0, y: 58 }, data: { label: 'Quorum', variant: 'senior' } },
      { id: 'grai', type: 'graiFlow', position: { x: 150, y: 58 }, data: { label: 'GRAI', variant: 'grai' } },
      { id: 'user', type: 'graiFlow', position: { x: 300, y: 58 }, data: { label: 'User', variant: 'user' } },
    ],
    edges: [
      {
        id: 'liquidate-open',
        source: 'quorum',
        target: 'grai',
        sourceHandle: 'right',
        targetHandle: 'left',
        label: '1. liquidate',
        data: { straight: true, labelAlong: 0.5, labelAbove: true, labelNowrap: true },
        ...edgeDefaults,
      },
      {
        id: 'liquidate-burn',
        source: 'user',
        target: 'grai',
        sourceHandle: 'bottom-out',
        targetHandle: 'bottom-in',
        label: '2. burn GRAI',
        data: { labelAlong: 0.5, labelNowrap: true },
        ...edgeDefaults,
      },
      {
        id: 'liquidate-redeem',
        source: 'grai',
        target: 'user',
        sourceHandle: 'top-out',
        targetHandle: 'top',
        label: '3. redeem assets',
        data: { labelAlong: 0.5, labelAbove: true, labelNowrap: true },
        ...edgeDefaults,
      },
    ],
  },
]

const GraiFlowNode = memo(function GraiFlowNode({ data }: { data: GraiFlowNodeData }) {
  return (
    <div className={`grai-flow-node grai-flow-node--${data.variant}`}>
      <Handle className="grai-flow-handle" type="target" position={Position.Left} id="left" />
      <Handle className="grai-flow-handle" type="target" position={Position.Top} id="top" />
      <Handle className="grai-flow-handle" type="target" position={Position.Right} id="right-in" />
      <Handle className="grai-flow-handle" type="target" position={Position.Right} id="right-bottom" style={{ top: '72%' }} />
      <Handle className="grai-flow-handle" type="target" position={Position.Bottom} id="bottom-in" />
      <span className="grai-flow-node-label">{data.label}</span>
      <Handle className="grai-flow-handle" type="source" position={Position.Top} id="top-out" />
      <Handle className="grai-flow-handle" type="source" position={Position.Left} id="left-out" />
      <Handle className="grai-flow-handle" type="source" position={Position.Right} id="right-top" style={{ top: '28%' }} />
      <Handle className="grai-flow-handle" type="source" position={Position.Right} id="right-bottom" style={{ top: '72%' }} />
      <Handle className="grai-flow-handle" type="source" position={Position.Right} id="right" />
      <Handle className="grai-flow-handle" type="source" position={Position.Bottom} id="bottom-out" />
    </div>
  )
})

type GraiFlowEdgeData = {
  straight?: boolean
  selfLoop?: boolean
  loopOffset?: number
  loopSide?: 'top' | 'bottom' | 'right'
  stepOffset?: number
  labelNearSource?: boolean
  /** 0 = at source, 1 = on-path label anchor from React Flow */
  labelAlong?: number
  labelAbove?: boolean
  labelBelow?: boolean
  labelAtFork?: boolean
  labelOffsetX?: number
  labelOffsetY?: number
  labelProminent?: boolean
  labelNowrap?: boolean
}

function GraiFlowEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  label,
  style,
  markerEnd,
  data,
}: EdgeProps) {
  const edgeData = data as GraiFlowEdgeData | undefined
  let edgePath: string
  let labelX: number
  let labelY: number

  if (edgeData?.selfLoop) {
    const loopOffset = edgeData.loopOffset ?? 48
    const loopSide = edgeData.loopSide ?? 'right'

    if (loopSide === 'top') {
      const arcY = Math.min(sourceY, targetY) - loopOffset
      const outwardLeft = sourceX - loopOffset * 0.5
      const outwardRight = targetX + loopOffset * 0.5
      edgePath = `M ${sourceX},${sourceY} L ${outwardLeft},${sourceY} L ${outwardLeft},${arcY} L ${outwardRight},${arcY} L ${outwardRight},${targetY} L ${targetX},${targetY}`
      labelX = (outwardLeft + outwardRight) / 2
      labelY = arcY
    } else if (loopSide === 'bottom') {
      const arcY = Math.max(sourceY, targetY) + loopOffset
      const outwardLeft = sourceX - loopOffset * 0.5
      const outwardRight = targetX + loopOffset * 0.5
      edgePath = `M ${sourceX},${sourceY} L ${outwardLeft},${sourceY} L ${outwardLeft},${arcY} L ${outwardRight},${arcY} L ${outwardRight},${targetY} L ${targetX},${targetY}`
      labelX = (outwardLeft + outwardRight) / 2
      labelY = arcY
    } else {
      const rightX = Math.max(sourceX, targetX) + loopOffset
      edgePath = `M ${sourceX},${sourceY} L ${rightX},${sourceY} L ${rightX},${targetY} L ${targetX},${targetY}`
      labelX = rightX
      labelY = (sourceY + targetY) / 2
    }
  } else {
    ;[edgePath, labelX, labelY] = edgeData?.straight
      ? getStraightPath({ sourceX, sourceY, targetX, targetY })
      : getSmoothStepPath({
          sourceX,
          sourceY,
          sourcePosition,
          targetX,
          targetY,
          targetPosition,
          borderRadius: 12,
          offset: edgeData?.stepOffset,
        })
  }
  let displayX: number
  let displayY: number

  if (edgeData?.labelAtFork) {
    const forkOffset = Math.min(44, Math.max(28, (labelX - sourceX) * 0.42))
    displayX = sourceX + forkOffset + (edgeData.labelOffsetX ?? 0)
    displayY = sourceY + 12 + (edgeData.labelOffsetY ?? 0)
  } else {
    const along = edgeData?.labelAlong ?? (edgeData?.labelNearSource ? 0.22 : 1)
    displayX = sourceX + (labelX - sourceX) * along
    displayY = sourceY + (labelY - sourceY) * along
    if (edgeData?.labelAbove) {
      displayY -= 22
    }
    if (edgeData?.labelBelow) {
      displayY += 22
    }
    displayX += edgeData?.labelOffsetX ?? 0
    displayY += edgeData?.labelOffsetY ?? 0
  }

  return (
    <>
      <BaseEdge id={id} path={edgePath} markerEnd={markerEnd} style={style} />
      {label ? (
        <EdgeLabelRenderer>
          <div
            className={`nodrag nopan grai-flow-edge-label${edgeData?.labelProminent ? ' is-prominent' : ''}${edgeData?.labelNowrap ? ' is-nowrap' : ''}`}
            style={{
              transform: `translate(-50%, -50%) translate(${displayX}px, ${displayY}px)`,
            }}
          >
            {label}
          </div>
        </EdgeLabelRenderer>
      ) : null}
    </>
  )
}

const nodeTypes: NodeTypes = { graiFlow: GraiFlowNode }
const edgeTypes: EdgeTypes = { graiFlow: GraiFlowEdge }

const FLOW_GROUPS: Array<{ id: 'core' | 'exit'; title: string; pill: string }> = [
  { id: 'core', title: 'Core flow', pill: 'Steps 1–6' },
  { id: 'exit', title: 'Exit options', pill: 'Optional' },
]

function buildFlowRail(diagram: FlowDiagramConfig): FlowRailStep[] {
  const nodes = new Map(diagram.nodes.map((node) => [node.id, node.data]))
  return diagram.edges.flatMap((edge) => {
    const from = nodes.get(edge.source)
    const to = nodes.get(edge.target)
    if (!from || !to || typeof edge.label !== 'string') return []
    const numbered = /^(\d+)\.\s*(.+)$/.exec(edge.label)
    return [
      {
        key: edge.id,
        index: numbered?.[1] ?? null,
        action: numbered?.[2] ?? edge.label,
        from,
        to,
        selfLoop: edge.source === edge.target,
      },
    ]
  })
}

function FlowActor({ node }: { node: GraiFlowNodeData }) {
  return <span className={`grai-token-flow-actor grai-token-flow-actor--${node.variant}`}>{node.label}</span>
}

function FlowRail({ steps }: { steps: FlowRailStep[] }) {
  const numbered = steps.some((step) => step.index)
  return (
    <ol className={`grai-token-flow-rail${numbered ? ' grai-token-flow-rail--numbered' : ''}`}>
      {steps.map((step) => (
        <li className="grai-token-flow-rail-item" key={step.key}>
          <span className={`grai-token-flow-rail-index${step.index ? '' : ' is-branch'}`} aria-hidden="true">
            {step.index ?? ''}
          </span>
          <span className="grai-token-flow-rail-action">{step.action}</span>
          <span
            className="grai-token-flow-rail-route"
            aria-label={step.selfLoop ? `${step.from.label} loops` : `${step.from.label} to ${step.to.label}`}
          >
            <FlowActor node={step.from} />
            {step.selfLoop ? (
              <Repeat className="grai-token-flow-rail-arrow" size={12} aria-hidden="true" />
            ) : (
              <>
                <ArrowRight className="grai-token-flow-rail-arrow" size={12} aria-hidden="true" />
                <FlowActor node={step.to} />
              </>
            )}
          </span>
        </li>
      ))}
    </ol>
  )
}

type FlowCanvasProps = {
  nodes: Node<GraiFlowNodeData>[]
  edges: Edge[]
  height: number
  fitPadding?: number
  centerInPane?: boolean
  paneOffsetY?: number
}

function FlowCanvas({
  nodes,
  edges,
  height,
  fitPadding = FLOW_FIT_PADDING,
  centerInPane = false,
  paneOffsetY = 0,
}: FlowCanvasProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const instanceRef = useRef<ReactFlowInstance<Node<GraiFlowNodeData>, Edge> | null>(null)
  const rafRef = useRef(0)
  const [isReady, setIsReady] = useState(false)
  const flowNodes = useMemo(() => nodes, [nodes])
  const flowEdges = useMemo(() => edges, [edges])

  const applyViewport = useCallback(() => {
    const instance = instanceRef.current
    const container = containerRef.current
    if (!instance || !container) return

    const padding = container.clientWidth < 520 ? 0.16 : fitPadding

    instance.fitView({
      padding,
      maxZoom: FLOW_FIXED_ZOOM,
      duration: 0,
    })

    if (centerInPane) {
      requestAnimationFrame(() => {
        const { zoom } = instance.getViewport()
        centerFlowInPane(instance, container, zoom, paneOffsetY)
      })
    }
  }, [centerInPane, fitPadding, paneOffsetY])

  useEffect(() => () => cancelAnimationFrame(rafRef.current), [])

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = requestAnimationFrame(() => {
        applyViewport()
      })
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [applyViewport])

  const onInit = useCallback((instance: ReactFlowInstance<Node<GraiFlowNodeData>, Edge>) => {
    instanceRef.current = instance
    cancelAnimationFrame(rafRef.current)
    setIsReady(false)
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = requestAnimationFrame(() => {
        applyViewport()
        setIsReady(true)
      })
    })
  }, [applyViewport])

  return (
    <div
      ref={containerRef}
      className={`grai-token-flow-canvas${isReady ? ' is-ready' : ''}`}
      style={{ height }}
    >
      <ReactFlow
        nodes={flowNodes}
        edges={flowEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onInit={onInit}
        proOptions={{ hideAttribution: true }}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        panOnDrag={false}
        zoomOnScroll={false}
        zoomOnPinch={false}
        zoomOnDoubleClick={false}
        preventScrolling={false}
        tabIndex={-1}
      >
        <Background gap={18} size={1} color="rgba(148, 163, 184, 0.14)" />
      </ReactFlow>
    </div>
  )
}

export function GraiTokenFlowDiagram({
  stepIds,
  className,
}: {
  stepIds?: string[]
  className?: string
} = {}) {
  const diagrams = useMemo(() => {
    if (!stepIds?.length) return FLOW_DIAGRAMS
    const selected = new Set(stepIds)
    return FLOW_DIAGRAMS.filter((diagram) => selected.has(diagram.id)).sort(
      (a, b) => stepIds.indexOf(a.id) - stepIds.indexOf(b.id),
    )
  }, [stepIds])

  return (
    <div
      className={['grai-token-flow', className].filter(Boolean).join(' ')}
      role="region"
      aria-label="GRAI token flow"
    >
      {FLOW_GROUPS.map((group) => {
        const groupDiagrams = diagrams.filter((diagram) => diagram.group === group.id)
        if (!groupDiagrams.length) return null
        return (
          <section className="grai-token-flow-group" key={group.id} aria-label={group.title}>
            <div className="grai-token-flow-group-head">
              <h3 className="grai-token-flow-group-title">{group.title}</h3>
              <span className={`grai-token-flow-pill${group.id === 'exit' ? ' grai-token-flow-pill--muted' : ''}`}>
                {group.pill}
              </span>
            </div>
            <div className={`grai-token-flow-grid grai-token-flow-grid--${group.id}`}>
              {groupDiagrams.map((diagram) => {
                const stepOrder = diagrams.indexOf(diagram)
                const stepNumber = stepIds?.length
                  ? FLOW_DIAGRAMS.findIndex((item) => item.id === diagram.id) + 1
                  : stepOrder + 1
                const [lead, ...facts] = diagram.description
                const rail = buildFlowRail(diagram)
                const headingId = `grai-token-flow-${diagram.id}`
                return (
                  <article
                    className={[
                      'grai-token-flow-step',
                      diagram.fullWidth ? 'grai-token-flow-step--full' : '',
                      diagram.group === 'exit' ? 'grai-token-flow-step--optional' : '',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    key={diagram.id}
                    aria-labelledby={headingId}
                    style={{ '--grai-flow-step-order': stepOrder } as CSSProperties}
                  >
                    <div className="grai-token-flow-step-head">
                      <span className="grai-token-flow-step-index">{stepNumber}</span>
                      <h4 className="grai-token-flow-step-title" id={headingId}>
                        {diagram.title}
                      </h4>
                      {diagram.kicker ? (
                        <span className="grai-token-flow-pill grai-token-flow-pill--muted">{diagram.kicker}</span>
                      ) : null}
                    </div>
                    <p className="grai-token-flow-step-lead">{lead}</p>
                    {diagram.conditions?.length ? (
                      <div className="grai-token-flow-conditions">
                        {diagram.conditions.map((condition, conditionIndex) => (
                          <Fragment key={condition}>
                            {conditionIndex > 0 ? <span className="grai-token-flow-condition-and">and</span> : null}
                            <span className="grai-token-flow-condition">
                              <span className="grai-token-flow-condition-index">{conditionIndex + 1}</span>
                              {condition}
                            </span>
                          </Fragment>
                        ))}
                      </div>
                    ) : null}
                    <div className="grai-token-flow-stage">
                      <FlowCanvas
                        nodes={diagram.nodes}
                        edges={diagram.edges}
                        height={diagram.height}
                        fitPadding={diagram.fitPadding}
                        centerInPane={diagram.centerInPane}
                        paneOffsetY={diagram.paneOffsetY}
                      />
                    </div>
                    {rail.length > 1 ? <FlowRail steps={rail} /> : null}
                    {facts.length ? (
                      <ul className="grai-token-flow-facts">
                        {facts.map((fact) => (
                          <li className="grai-token-flow-fact" key={fact}>
                            {fact}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </article>
                )
              })}
            </div>
          </section>
        )
      })}
    </div>
  )
}
