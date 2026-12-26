import {
  getGitGraphLaneColor,
  type GitGraphLaneEdge,
  type GitGraphLayoutRow,
} from "@t3tools/client-runtime/git-graph-layout";
import { memo } from "react";
import { View } from "nitro-ui-renderer";

import { colorWithAlpha, useTheme } from "../../ui/theme.ts";

const STROKE = 2;
const HALF_STROKE = STROKE / 2;
const CORNER = 6;
const PAD_LEFT = 8;
const PAD_RIGHT = 6;
/** Vertical center of the commit dot, aligned with the top title band of each row. */
export const GIT_GRAPH_NODE_CENTER_Y = 22;
const MAX_DISPLAY_LANES = 8;

function laneSpacingFor(maxLanes: number): number {
  return maxLanes > 5 ? 11 : 14;
}

export function gitGraphLaneWidth(maxLanes: number): number {
  const lanes = Math.max(1, Math.min(maxLanes, MAX_DISPLAY_LANES));
  return PAD_LEFT + lanes * laneSpacingFor(maxLanes) + PAD_RIGHT;
}

function laneCenterX(lane: number, maxLanes: number): number {
  const clamped = Math.max(0, Math.min(lane, MAX_DISPLAY_LANES - 1));
  const spacing = laneSpacingFor(maxLanes);
  return PAD_LEFT + clamped * spacing + spacing / 2;
}

function IncomingEdge(props: { readonly edge: GitGraphLaneEdge; readonly maxLanes: number }) {
  const color = getGitGraphLaneColor(props.edge.colorIndex);
  const fromX = laneCenterX(props.edge.fromLane, props.maxLanes);
  const toX = laneCenterX(props.edge.toLane, props.maxLanes);
  if (fromX === toX) {
    return (
      <View
        layout={{
          position: "absolute",
          left: fromX - HALF_STROKE,
          top: 0,
          width: STROKE,
          height: GIT_GRAPH_NODE_CENTER_Y,
        }}
        style={{ background: color }}
      />
    );
  }
  if (fromX < toX) {
    return (
      <View
        layout={{
          position: "absolute",
          left: fromX - HALF_STROKE,
          top: 0,
          width: toX - fromX + HALF_STROKE,
          height: GIT_GRAPH_NODE_CENTER_Y + HALF_STROKE,
          overflow: "hidden",
        }}
      >
        <View
          layout={{
            position: "absolute",
            left: 0,
            bottom: 0,
            top: -(CORNER + 4),
            right: -(CORNER + 4),
            borderWidth: STROKE,
          }}
          style={{ borderColor: color, cornerRadius: CORNER }}
        />
      </View>
    );
  }
  return (
    <View
      layout={{
        position: "absolute",
        left: toX,
        top: 0,
        width: fromX - toX + HALF_STROKE,
        height: GIT_GRAPH_NODE_CENTER_Y + HALF_STROKE,
        overflow: "hidden",
      }}
    >
      <View
        layout={{
          position: "absolute",
          right: 0,
          bottom: 0,
          top: -(CORNER + 4),
          left: -(CORNER + 4),
          borderWidth: STROKE,
        }}
        style={{ borderColor: color, cornerRadius: CORNER }}
      />
    </View>
  );
}

function OutgoingEdge(props: { readonly edge: GitGraphLaneEdge; readonly maxLanes: number }) {
  const color = getGitGraphLaneColor(props.edge.colorIndex);
  const fromX = laneCenterX(props.edge.fromLane, props.maxLanes);
  const toX = laneCenterX(props.edge.toLane, props.maxLanes);
  if (fromX === toX) {
    return (
      <View
        layout={{
          position: "absolute",
          left: fromX - HALF_STROKE,
          top: GIT_GRAPH_NODE_CENTER_Y,
          bottom: 0,
          width: STROKE,
        }}
        style={{ background: color }}
      />
    );
  }
  if (fromX < toX) {
    return (
      <View
        layout={{
          position: "absolute",
          left: fromX,
          top: GIT_GRAPH_NODE_CENTER_Y - HALF_STROKE,
          width: toX - fromX + HALF_STROKE,
          bottom: 0,
          overflow: "hidden",
        }}
      >
        <View
          layout={{
            position: "absolute",
            right: 0,
            top: 0,
            left: -(CORNER + 4),
            bottom: -(CORNER + 4),
            borderWidth: STROKE,
          }}
          style={{ borderColor: color, cornerRadius: CORNER }}
        />
      </View>
    );
  }
  return (
    <View
      layout={{
        position: "absolute",
        left: toX - HALF_STROKE,
        top: GIT_GRAPH_NODE_CENTER_Y - HALF_STROKE,
        width: fromX - toX + HALF_STROKE,
        bottom: 0,
        overflow: "hidden",
      }}
    >
      <View
        layout={{
          position: "absolute",
          left: 0,
          top: 0,
          right: -(CORNER + 4),
          bottom: -(CORNER + 4),
          borderWidth: STROKE,
        }}
        style={{ borderColor: color, cornerRadius: CORNER }}
      />
    </View>
  );
}

/**
 * Renders one commit row's swimlanes, incoming/outgoing branch elbows, and node marker using
 * pure Nitro `View` primitives.
 */
export const GitGraphLaneGraph = memo(function GitGraphLaneGraph(props: {
  readonly row: GitGraphLayoutRow;
  readonly maxLanes: number;
  readonly surfaceColor: string;
}) {
  const theme = useTheme();
  const { row, maxLanes, surfaceColor } = props;
  const width = gitGraphLaneWidth(maxLanes);
  const nodeColor =
    row.kind === "working-tree" ? theme.warning : getGitGraphLaneColor(row.colorIndex);
  const cx = laneCenterX(row.lane, maxLanes);

  const nodeSize = row.kind === "working-tree" ? 10 : row.isHead ? 10 : row.isMerge ? 10 : 8;
  const haloSize = nodeSize + 6;

  return (
    <View layout={{ width, alignSelf: "stretch", flexShrink: 0 }}>
      {row.passThroughLanes.map((segment) => (
        <View
          key={`p:${segment.lane}`}
          layout={{
            position: "absolute",
            left: laneCenterX(segment.lane, maxLanes) - HALF_STROKE,
            top: 0,
            bottom: 0,
            width: STROKE,
          }}
          style={{ background: getGitGraphLaneColor(segment.colorIndex) }}
        />
      ))}
      {row.incomingEdges.map((edge) => (
        <IncomingEdge
          key={`i:${edge.fromLane}:${edge.toLane}:${edge.colorIndex}`}
          edge={edge}
          maxLanes={maxLanes}
        />
      ))}
      {row.outgoingEdges.map((edge) => (
        <OutgoingEdge
          key={`o:${edge.fromLane}:${edge.toLane}:${edge.colorIndex}`}
          edge={edge}
          maxLanes={maxLanes}
        />
      ))}
      {row.isHead ? (
        <View
          layout={{
            position: "absolute",
            left: cx - haloSize / 2,
            top: GIT_GRAPH_NODE_CENTER_Y - haloSize / 2,
            width: haloSize,
            height: haloSize,
          }}
          style={{
            background: colorWithAlpha(nodeColor, 0.24),
            cornerRadius: haloSize / 2,
          }}
        />
      ) : null}
      {row.kind === "working-tree" ? (
        <View
          layout={{
            position: "absolute",
            left: cx - nodeSize / 2,
            top: GIT_GRAPH_NODE_CENTER_Y - nodeSize / 2,
            width: nodeSize,
            height: nodeSize,
            borderWidth: 2,
          }}
          style={{
            background: surfaceColor,
            borderColor: nodeColor,
            cornerRadius: nodeSize / 2,
          }}
        />
      ) : row.isMerge ? (
        <View
          layout={{
            position: "absolute",
            left: cx - nodeSize / 2,
            top: GIT_GRAPH_NODE_CENTER_Y - nodeSize / 2,
            width: nodeSize,
            height: nodeSize,
            borderWidth: 2,
          }}
          style={{
            background: surfaceColor,
            borderColor: nodeColor,
            cornerRadius: nodeSize / 2,
          }}
        />
      ) : (
        <View
          layout={{
            position: "absolute",
            left: cx - (nodeSize + 2) / 2,
            top: GIT_GRAPH_NODE_CENTER_Y - (nodeSize + 2) / 2,
            width: nodeSize + 2,
            height: nodeSize + 2,
            borderWidth: 1.5,
          }}
          style={{
            background: nodeColor,
            borderColor: surfaceColor,
            cornerRadius: (nodeSize + 2) / 2,
          }}
        />
      )}
    </View>
  );
});
