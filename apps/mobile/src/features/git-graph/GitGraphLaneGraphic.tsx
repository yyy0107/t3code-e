import {
  getGitGraphLaneColor,
  gitGraphRowLaneCount,
  type GitGraphLayoutRow,
} from "@t3tools/client-runtime/git-graph-layout";
import { View } from "react-native";
import Svg, { Circle, Line, Path } from "react-native-svg";

import { useControlTheme } from "../../components/ui/useControlTheme";

const LANE_WIDTH = 11;
const PAD_LEFT = 8;
const PAD_RIGHT = 6;
const MAX_RENDERED_LANES = 8;
const CORNER_RADIUS = 5;
const NODE_RADIUS = 3;
const MERGE_OUTER_RADIUS = 4.25;
const MERGE_INNER_RADIUS = 1.75;
const HEAD_HALO_RADIUS = 6.75;
const HEAD_RING_RADIUS = 4.5;
const STROKE_WIDTH = 1.4;
const NODE_CENTER_Y = 17;

function laneCenterX(lane: number): number {
  const clamped = Math.max(0, Math.min(lane, MAX_RENDERED_LANES - 1));
  return PAD_LEFT + clamped * LANE_WIDTH + LANE_WIDTH / 2;
}

export function GitGraphLaneGraphic(props: {
  readonly row: GitGraphLayoutRow;
  readonly height: number;
}) {
  const { colors } = useControlTheme();
  const visibleLanes = gitGraphRowLaneCount(props.row, MAX_RENDERED_LANES);
  const width = PAD_LEFT + visibleLanes * LANE_WIDTH + PAD_RIGHT;
  const height = Math.max(40, props.height);
  const midY = NODE_CENTER_Y;
  const nodeX = laneCenterX(props.row.lane);
  const isWorkingTree = props.row.kind === "working-tree";
  const nodeColor = isWorkingTree ? "#f59e0b" : getGitGraphLaneColor(props.row.colorIndex);
  const surfaceColor = colors["--color-screen"];

  return (
    <View style={{ width, height, overflow: "hidden" }} pointerEvents="none">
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
          const stroke = isWorkingTree ? "#f59e0b" : getGitGraphLaneColor(edge.colorIndex);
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
                strokeDasharray={isWorkingTree ? "3 2.5" : undefined}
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
              strokeDasharray={isWorkingTree ? "3 2.5" : undefined}
            />
          );
        })}

        {isWorkingTree ? (
          <>
            <Circle
              cx={nodeX}
              cy={midY}
              r={HEAD_RING_RADIUS}
              fill={surfaceColor}
              stroke="#f59e0b"
              strokeWidth={1.5}
              strokeDasharray="2.5 2"
            />
            <Circle cx={nodeX} cy={midY} r={1.8} fill="#f59e0b" />
          </>
        ) : props.row.isHead ? (
          <>
            <Circle cx={nodeX} cy={midY} r={HEAD_HALO_RADIUS} fill={nodeColor} opacity={0.2} />
            <Circle
              cx={nodeX}
              cy={midY}
              r={HEAD_RING_RADIUS}
              fill={surfaceColor}
              stroke={nodeColor}
              strokeWidth={1.75}
            />
            <Circle cx={nodeX} cy={midY} r={2} fill={nodeColor} />
          </>
        ) : props.row.isMerge ? (
          <>
            <Circle
              cx={nodeX}
              cy={midY}
              r={MERGE_OUTER_RADIUS}
              fill={surfaceColor}
              stroke={nodeColor}
              strokeWidth={1.5}
            />
            <Circle cx={nodeX} cy={midY} r={MERGE_INNER_RADIUS} fill={nodeColor} />
          </>
        ) : (
          <Circle
            cx={nodeX}
            cy={midY}
            r={NODE_RADIUS}
            fill={nodeColor}
            stroke={surfaceColor}
            strokeWidth={1}
          />
        )}
      </Svg>
    </View>
  );
}
