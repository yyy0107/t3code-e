import {
  getGitGraphLaneColor,
  type GitGraphLayoutRow,
} from "@t3tools/client-runtime/git-graph-layout";
import { View } from "react-native";
import Svg, { Circle, Line, Path } from "react-native-svg";

import { useControlTheme } from "../../components/ui/useControlTheme";

const LANE_WIDTH = 14;
const HORIZONTAL_PADDING = 6;
const MAX_RENDERED_LANES = 7;
const NODE_RADIUS = 4;
const HEAD_OUTER_RADIUS = 6.5;
const STROKE_WIDTH = 2;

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
  const width = gitGraphLaneGraphicWidth(props.maxLanes);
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
          const controlY = midY * 0.55;
          return (
            <Path
              key={edgeKey}
              d={`M ${x1} 0 C ${x1} ${controlY}, ${x2} ${controlY}, ${x2} ${midY}`}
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
          const controlY = midY + (height - midY) * 0.45;
          return (
            <Path
              key={edgeKey}
              d={`M ${x1} ${midY} C ${x1} ${controlY}, ${x2} ${controlY}, ${x2} ${height}`}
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
