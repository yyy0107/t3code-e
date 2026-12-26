import {
  getGitGraphLaneColor,
  type GitGraphLayoutRow,
} from "@t3tools/client-runtime/git-graph-layout";
import { memo } from "react";

export const GIT_GRAPH_ROW_HEIGHT = 28;
const LANE_WIDTH = 11;
const PADDING_X = 8;
const CORNER_RADIUS = 5;
const STROKE_WIDTH = 1.35;
const NODE_RADIUS = 3;
const MERGE_OUTER_RADIUS = 4.25;
const MERGE_INNER_RADIUS = 1.75;
const HEAD_HALO_RADIUS = 6.75;
const HEAD_RING_RADIUS = 4.5;

function laneCenterX(lane: number): number {
  return PADDING_X + lane * LANE_WIDTH + LANE_WIDTH / 2;
}

function rowLaneCount(row: GitGraphLayoutRow): number {
  let highest = row.lane;
  for (const segment of row.passThroughLanes) {
    if (segment.lane > highest) highest = segment.lane;
  }
  for (const edge of row.incomingEdges) {
    if (edge.fromLane > highest) highest = edge.fromLane;
    if (edge.toLane > highest) highest = edge.toLane;
  }
  for (const edge of row.outgoingEdges) {
    if (edge.fromLane > highest) highest = edge.fromLane;
    if (edge.toLane > highest) highest = edge.toLane;
  }
  return highest + 1;
}

function incomingPath(fromLane: number, toLane: number, midY: number): string {
  const x1 = laneCenterX(fromLane);
  const x2 = laneCenterX(toLane);
  if (x1 === x2) {
    return `M ${x1} 0 V ${midY}`;
  }
  const dir = x2 > x1 ? 1 : -1;
  const r = Math.min(CORNER_RADIUS, Math.abs(x2 - x1), midY);
  return `M ${x1} 0 V ${midY - r} Q ${x1} ${midY} ${x1 + dir * r} ${midY} H ${x2}`;
}

function outgoingPath(fromLane: number, toLane: number, midY: number, height: number): string {
  const x1 = laneCenterX(fromLane);
  const x2 = laneCenterX(toLane);
  if (x1 === x2) {
    return `M ${x1} ${midY} V ${height}`;
  }
  const dir = x2 > x1 ? 1 : -1;
  const r = Math.min(CORNER_RADIUS, Math.abs(x2 - x1), height - midY);
  return `M ${x1} ${midY} H ${x2 - dir * r} Q ${x2} ${midY} ${x2} ${midY + r} V ${height}`;
}

export const GitGraphSwimlane = memo(function GitGraphSwimlane({
  row,
}: {
  readonly row: GitGraphLayoutRow;
}) {
  const height = GIT_GRAPH_ROW_HEIGHT;
  const midY = height / 2;
  const laneCount = rowLaneCount(row);
  const width = PADDING_X * 2 + laneCount * LANE_WIDTH;
  const cx = laneCenterX(row.lane);
  const nodeColor = getGitGraphLaneColor(row.colorIndex);
  const isWorkingTree = row.kind === "working-tree";

  return (
    <svg
      aria-hidden="true"
      className="block shrink-0 select-none overflow-hidden"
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
          strokeLinecap="butt"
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
          strokeLinecap="butt"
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
            strokeWidth={1.5}
            strokeDasharray="2.5 2"
          />
          <circle cx={cx} cy={midY} r={1.8} fill="var(--color-warning-foreground)" />
        </g>
      ) : row.isHead ? (
        <g>
          <circle cx={cx} cy={midY} r={HEAD_HALO_RADIUS} fill={nodeColor} opacity={0.2} />
          <circle
            cx={cx}
            cy={midY}
            r={HEAD_RING_RADIUS}
            fill="var(--background)"
            stroke={nodeColor}
            strokeWidth={1.75}
          />
          <circle cx={cx} cy={midY} r={2} fill={nodeColor} />
        </g>
      ) : row.isMerge ? (
        <g>
          <circle
            cx={cx}
            cy={midY}
            r={MERGE_OUTER_RADIUS}
            fill="var(--background)"
            stroke={nodeColor}
            strokeWidth={1.5}
          />
          <circle cx={cx} cy={midY} r={MERGE_INNER_RADIUS} fill={nodeColor} />
        </g>
      ) : (
        <circle
          cx={cx}
          cy={midY}
          r={NODE_RADIUS}
          fill={nodeColor}
          stroke="var(--background)"
          strokeWidth={1}
        />
      )}
    </svg>
  );
});
