import type { PullRequestDetail } from "@t3tools/contracts/pullRequest";
import { Menu } from "../../components/ui/Menu";
import { PullRequestCardRow } from "./PullRequestControls";
import type { CheckIntent } from "@t3tools/client-runtime/pull-request-checks";
import type { PullRequestAgentTask } from "@t3tools/client-runtime/pull-request-agent-tasks";
import { usePullRequestAgentActions } from "./usePullRequestAgentActions";
import type { PullRequestParams } from "./usePullRequestDiff";

export function PullRequestAgentRow(props: {
  readonly pr: PullRequestDetail;
  readonly params: PullRequestParams;
  readonly task: PullRequestAgentTask;
  readonly title?: string;
}) {
  const agent = usePullRequestAgentActions(props.params, props.pr);
  return <AgentActionRow agent={agent} task={props.task} title={props.title} />;
}

export function AgentActionRow(props: {
  readonly agent: ReturnType<typeof usePullRequestAgentActions>;
  readonly title?: string | undefined;
  readonly task: PullRequestAgentTask | "checks";
  readonly intent?: CheckIntent;
  readonly row?: string;
}) {
  const { agent, intent, row: token } = props;
  if (!agent.canAsk) return null;
  const action = agent.menuAction(props.task, token);
  const row = (
    <PullRequestCardRow
      title={props.title ?? action.title}
      icon="hammer"
      accessibilityLabel={props.title ?? action.title}
      menu={agent.chooseThread && !action.attributes.disabled}
      onPress={
        action.attributes.disabled || agent.chooseThread
          ? undefined
          : () => agent.start(props.task, undefined, intent)
      }
    />
  );
  if (!agent.chooseThread || action.attributes.disabled) return row;
  return (
    <Menu
      title={props.title ?? action.title}
      actions={agent.threadActions(props.task, token)}
      onPressAction={({ nativeEvent }) => agent.select(nativeEvent.event, intent, token)}
    >
      {row}
    </Menu>
  );
}
