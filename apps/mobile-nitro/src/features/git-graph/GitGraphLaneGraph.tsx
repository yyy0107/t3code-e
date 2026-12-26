import {
  getGitGraphLaneColor,
  gitGraphRowLaneCount,
  type GitGraphLaneEdge,
  type GitGraphLayoutRow,
} from "@t3tools/client-runtime/git-graph-layout";
import { memo } from "react";
import { View } from "nitro-ui-renderer";

import { colorWithAlpha, useTheme } from "../../ui/theme.ts";

const LANE_WIDTH = 11;
const STROKE = 1.5;
const HALF_STROKE = STROKE / 2;
const CORNER = 5;
const PAD_LEFT = 8;
const PAD_RIGHT = 6;
/** Vertical center of the commit dot, aligned with the single-line title band of each row. */
const GIT_GRAPH_NODE_CENTER_Y = 17;
const MAX_DISPLAY_LANES = 8;

function laneCenterX(lane: number): number {
  const clamped = Math.max(0, Math.min(lane, MAX_DISPLAY_LANES - 1));
  return PAD_LEFT + clamped * LANE_WIDTH + LANE_WIDTH / 2;
}

function IncomingEdge(props: { readonly edge: GitGraphLaneEdge }) {
  const color = getGitGraphLaneColor(props.edge.colorIndex);
  const fromX = laneCenterX(props.edge.fromLane);
  const toX = laneCenterX(props.edge.toLane);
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

function OutgoingEdge(props: { readonly edge: GitGraphLaneEdge; readonly colorOverride?: string }) {
  const color = props.colorOverride ?? getGitGraphLaneColor(props.edge.colorIndex);
  const fromX = laneCenterX(props.edge.fromLane);
  const toX = laneCenterX(props.edge.toLane);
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
 * pure Nitro `View` primitives, matching desktop's per-row dynamic width and bullseye nodes.
 */
export const GitGraphLaneGraph = memo(function GitGraphLaneGraph(props: {
  readonly row: GitGraphLayoutRow;
  readonly surfaceColor: string;
}) {
  const theme = useTheme();
  const { row, surfaceColor } = props;
  const rowLanes = gitGraphRowLaneCount(row, MAX_DISPLAY_LANES);
  const width = PAD_LEFT + rowLanes * LANE_WIDTH + PAD_RIGHT;
  const isWorkingTree = row.kind === "working-tree";
  const nodeColor = isWorkingTree ? theme.warning : getGitGraphLaneColor(row.colorIndex);
  const cx = laneCenterX(row.lane);

  const ringSize = 9;
  const innerDotSize = isWorkingTree ? 3.5 : row.isHead ? 4 : 3.5;
  const haloSize = 14;
  const regularDotSize = 8;

  return (
    <View layout={{ width, alignSelf: "stretch", flexShrink: 0, overflow: "hidden" }}>
      {row.passThroughLanes.map((segment) => (
        <View
          key={`p:${segment.lane}`}
          layout={{
            position: "absolute",
            left: laneCenterX(segment.lane) - HALF_STROKE,
            top: 0,
            bottom: 0,
            width: STROKE,
          }}
          style={{ background: getGitGraphLaneColor(segment.colorIndex) }}
        />
      ))}
      {row.incomingEdges.map((edge) => (
        <IncomingEdge key={`i:${edge.fromLane}:${edge.toLane}:${edge.colorIndex}`} edge={edge} />
      ))}
      {row.outgoingEdges.map((edge) => (
        <OutgoingEdge
          key={`o:${edge.fromLane}:${edge.toLane}:${edge.colorIndex}`}
          edge={edge}
          {...(isWorkingTree ? { colorOverride: theme.warning } : {})}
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
            background: colorWithAlpha(nodeColor, 0.2),
            cornerRadius: haloSize / 2,
          }}
        />
      ) : null}
      {isWorkingTree || row.isHead || row.isMerge ? (
        <>
          <View
            layout={{
              position: "absolute",
              left: cx - ringSize / 2,
              top: GIT_GRAPH_NODE_CENTER_Y - ringSize / 2,
              width: ringSize,
              height: ringSize,
              borderWidth: row.isHead ? 1.75 : 1.5,
            }}
            style={{
              background: surfaceColor,
              borderColor: nodeColor,
              cornerRadius: ringSize / 2,
            }}
          />
          <View
            layout={{
              position: "absolute",
              left: cx - innerDotSize / 2,
              top: GIT_GRAPH_NODE_CENTER_Y - innerDotSize / 2,
              width: innerDotSize,
              height: innerDotSize,
            }}
            style={{
              background: nodeColor,
              cornerRadius: innerDotSize / 2,
            }}
          />
        </>
      ) : (
        <View
          layout={{
            position: "absolute",
            left: cx - regularDotSize / 2,
            top: GIT_GRAPH_NODE_CENTER_Y - regularDotSize / 2,
            width: regularDotSize,
            height: regularDotSize,
            borderWidth: 1,
          }}
          style={{
            background: nodeColor,
            borderColor: surfaceColor,
            cornerRadius: regularDotSize / 2,
          }}
        />
      )}
    </View>
  );
});
