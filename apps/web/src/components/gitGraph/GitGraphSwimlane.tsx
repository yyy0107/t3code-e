import {
  getGitGraphLaneColor,
  type GitGraphLayoutRow,
} from "@t3tools/client-runtime/git-graph-layout";
import { memo } from "react";

export const GIT_GRAPH_ROW_HEIGHT = 34;
const LANE_WIDTH = 12;
const PADDING_X = 8;
const STROKE_WIDTH = 1.75;
const NODE_RADIUS = 3.25;
const MERGE_OUTER_RADIUS = 4.75;
const HEAD_HALO_RADIUS = 7;
const HEAD_RING_RADIUS = 4.75;

function laneCenterX(lane: number): number {
  return PADDING_X + lane * LANE_WIDTH + LANE_WIDTH / 2;
}

function gitGraphSwimlaneWidth(maxLanes: number): number {
  const clamped = Math.max(1, Math.min(maxLanes, 10));
  return PADDING_X * 2 + clamped * LANE_WIDTH + 4;
}

function incomingPath(fromLane: number, toLane: number, midY: number): string {
  const x1 = laneCenterX(fromLane);
  const x2 = laneCenterX(toLane);
  if (x1 === x2) {
    return `M ${x1} 0 L ${x2} ${midY}`;
  }
  const c1y = midY * 0.55;
  const c2y = midY * 0.45;
  return `M ${x1} 0 C ${x1} ${c1y}, ${x2} ${c2y}, ${x2} ${midY}`;
}

function outgoingPath(fromLane: number, toLane: number, midY: number, height: number): string {
  const x1 = laneCenterX(fromLane);
  const x2 = laneCenterX(toLane);
  if (x1 === x2) {
    return `M ${x1} ${midY} L ${x2} ${height}`;
  }
  const delta = height - midY;
  const c1y = midY + delta * 0.45;
  const c2y = midY + delta * 0.55;
  return `M ${x1} ${midY} C ${x1} ${c1y}, ${x2} ${c2y}, ${x2} ${height}`;
}

export const GitGraphSwimlane = memo(function GitGraphSwimlane({
  row,
  maxLanes,
}: {
  readonly row: GitGraphLayoutRow;
  readonly maxLanes: number;
}) {
  const height = GIT_GRAPH_ROW_HEIGHT;
  const midY = height / 2;
  const width = gitGraphSwimlaneWidth(maxLanes);
  const cx = laneCenterX(row.lane);
  const nodeColor = getGitGraphLaneColor(row.colorIndex);
  const isWorkingTree = row.kind === "working-tree";

  return (
    <svg
      aria-hidden="true"
      className="block shrink-0 select-none overflow-visible"
      height={height}
      width={width}
      viewBox={`0 0 ${width} ${height}`}
    >
      {row.passThroughLanes.map((segment) => {
        const x = laneCenterX(segment.lane);
        return (
          <line
            key={`pass-${segment.lane}`}
            x1={x}
            y1={0}
            x2={x}
            y2={height}
            stroke={getGitGraphLaneColor(segment.colorIndex)}
            strokeWidth={STROKE_WIDTH}
            strokeLinecap="butt"
          />
        );
      })}

      {row.incomingEdges.map((edge) => (
        <path
          key={`in-${edge.fromLane}-${edge.toLane}`}
          d={incomingPath(edge.fromLane, edge.toLane, midY)}
          fill="none"
          stroke={getGitGraphLaneColor(edge.colorIndex)}
          strokeWidth={STROKE_WIDTH}
          strokeLinecap="round"
        />
      ))}

      {row.outgoingEdges.map((edge) => (
        <path
          key={`out-${edge.fromLane}-${edge.toLane}`}
          d={outgoingPath(edge.fromLane, edge.toLane, midY, height)}
          fill="none"
          stroke={
            isWorkingTree
              ? "var(--color-warning-foreground)"
              : getGitGraphLaneColor(edge.colorIndex)
          }
          strokeWidth={STROKE_WIDTH}
          strokeDasharray={isWorkingTree ? "3 2.5" : undefined}
          strokeLinecap="round"
        />
      ))}

      {isWorkingTree ? (
        <g>
          <circle
            cx={cx}
            cy={midY}
            r={HEAD_RING_RADIUS}
            fill="var(--background)"
            stroke="var(--color-warning-foreground)"
            strokeWidth={1.75}
            strokeDasharray="2.5 2"
          />
          <circle cx={cx} cy={midY} r={2} fill="var(--color-warning-foreground)" />
        </g>
      ) : row.isHead ? (
        <g>
          <circle cx={cx} cy={midY} r={HEAD_HALO_RADIUS} fill={nodeColor} opacity={0.22} />
          <circle
            cx={cx}
            cy={midY}
            r={HEAD_RING_RADIUS}
            fill="var(--background)"
            stroke={nodeColor}
            strokeWidth={2}
          />
          <circle cx={cx} cy={midY} r={2.3} fill={nodeColor} />
        </g>
      ) : row.isMerge ? (
        <g>
          <circle
            cx={cx}
            cy={midY}
            r={MERGE_OUTER_RADIUS}
            fill="var(--background)"
            stroke={nodeColor}
            strokeWidth={1.75}
          />
          <circle cx={cx} cy={midY} r={2} fill={nodeColor} />
        </g>
      ) : (
        <circle
          cx={cx}
          cy={midY}
          r={NODE_RADIUS}
          fill={nodeColor}
          stroke="var(--background)"
          strokeWidth={1.5}
        />
      )}
    </svg>
  );
});
