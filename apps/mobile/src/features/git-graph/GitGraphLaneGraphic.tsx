import {
  getGitGraphLaneColor,
  type GitGraphLayoutRow,
} from "@t3tools/client-runtime/git-graph-layout";
import { View } from "react-native";
import Svg, { Circle, Line, Path } from "react-native-svg";

import { useControlTheme } from "../../components/ui/useControlTheme";

const LANE_WIDTH = 12;
const HORIZONTAL_PADDING = 6;
const MAX_RENDERED_LANES = 7;
const CORNER_RADIUS = 5;
const NODE_RADIUS = 3.25;
const HEAD_OUTER_RADIUS = 6;
const STROKE_WIDTH = 1.5;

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
  return Math.max(1, Math.min(highest + 1, MAX_RENDERED_LANES));
}

export function gitGraphLaneGraphicWidth(maxLanes: number): number {
  const visibleLanes = Math.max(1, Math.min(maxLanes, MAX_RENDERED_LANES));
  return HORIZONTAL_PADDING * 2 + visibleLanes * LANE_WIDTH;
}

function laneCenterX(lane: number): number {
  const clamped = Math.min(lane, MAX_RENDERED_LANES - 1);
  return HORIZONTAL_PADDING + clamped * LANE_WIDTH + LANE_WIDTH / 2;
}

export function GitGraphLaneGraphic(props: {
  readonly row: GitGraphLayoutRow;
  readonly maxLanes: number;
  readonly height: number;
}) {
  const { colors } = useControlTheme();
  const width = gitGraphLaneGraphicWidth(Math.min(props.maxLanes, rowLaneCount(props.row)));
  const height = Math.max(44, props.height);
  const midY = height / 2;
  const nodeX = laneCenterX(props.row.lane);
  const nodeColor = getGitGraphLaneColor(props.row.colorIndex);
  const surfaceColor = colors["--color-screen"];

  return (
    <View style={{ width, height }} pointerEvents="none">
      <Svg width={width} height={height}>
        {props.row.passThroughLanes.map((segment) => {
          const x = laneCenterX(segment.lane);
          return (
            <Line
              key={`pt:${segment.lane}`}
              x1={x}
              y1={0}
              x2={x}
              y2={height}
              stroke={getGitGraphLaneColor(segment.colorIndex)}
              strokeWidth={STROKE_WIDTH}
              strokeOpacity={0.75}
            />
          );
        })}

        {props.row.incomingEdges.map((edge) => {
          const x1 = laneCenterX(edge.fromLane);
          const x2 = laneCenterX(edge.toLane);
          const stroke = getGitGraphLaneColor(edge.colorIndex);
          const edgeKey = `in:${edge.fromLane}:${edge.toLane}:${edge.colorIndex}`;
          if (x1 === x2) {
            return (
              <Line
                key={edgeKey}
                x1={x1}
                y1={0}
                x2={x2}
                y2={midY}
                stroke={stroke}
                strokeWidth={STROKE_WIDTH}
              />
            );
          }
          const dir = x2 > x1 ? 1 : -1;
          const r = Math.min(CORNER_RADIUS, Math.abs(x2 - x1), midY);
          return (
            <Path
              key={edgeKey}
              d={`M ${x1} 0 V ${midY - r} Q ${x1} ${midY} ${x1 + dir * r} ${midY} H ${x2}`}
              fill="none"
              stroke={stroke}
              strokeWidth={STROKE_WIDTH}
            />
          );
        })}

        {props.row.outgoingEdges.map((edge) => {
          const x1 = laneCenterX(edge.fromLane);
          const x2 = laneCenterX(edge.toLane);
          const stroke = getGitGraphLaneColor(edge.colorIndex);
          const edgeKey = `out:${edge.fromLane}:${edge.toLane}:${edge.colorIndex}`;
          if (x1 === x2) {
            return (
              <Line
                key={edgeKey}
                x1={x1}
                y1={midY}
                x2={x2}
                y2={height}
                stroke={stroke}
                strokeWidth={STROKE_WIDTH}
              />
            );
          }
          const dir = x2 > x1 ? 1 : -1;
          const r = Math.min(CORNER_RADIUS, Math.abs(x2 - x1), height - midY);
          return (
            <Path
              key={edgeKey}
              d={`M ${x1} ${midY} H ${x2 - dir * r} Q ${x2} ${midY} ${x2} ${midY + r} V ${height}`}
              fill="none"
              stroke={stroke}
              strokeWidth={STROKE_WIDTH}
            />
          );
        })}

        {props.row.kind === "working-tree" ? (
          <Circle
            cx={nodeX}
            cy={midY}
            r={NODE_RADIUS + 1}
            fill={surfaceColor}
            stroke="#f59e0b"
            strokeWidth={2}
            strokeDasharray="2.5 2"
          />
        ) : props.row.isHead ? (
          <>
            <Circle
              cx={nodeX}
              cy={midY}
              r={HEAD_OUTER_RADIUS}
              fill={surfaceColor}
              stroke={nodeColor}
              strokeWidth={2}
            />
            <Circle cx={nodeX} cy={midY} r={3} fill={nodeColor} />
          </>
        ) : props.row.isMerge ? (
          <Circle
            cx={nodeX}
            cy={midY}
            r={NODE_RADIUS + 0.5}
            fill={surfaceColor}
            stroke={nodeColor}
            strokeWidth={2.25}
          />
        ) : (
          <Circle
            cx={nodeX}
            cy={midY}
            r={NODE_RADIUS}
            fill={nodeColor}
            stroke={surfaceColor}
            strokeWidth={1.5}
          />
        )}
      </Svg>
    </View>
  );
}
