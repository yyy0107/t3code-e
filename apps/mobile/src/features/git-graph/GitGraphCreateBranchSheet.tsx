import { useAtomValue } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { sanitizeNewRefName } from "@t3tools/shared/git";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { FitSheet } from "../../components/ui/FitSheet";
import { FormField, FormSection } from "../../components/ui/FormSection";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { gitGraphEnvironment } from "../../state/gitGraph";
import { useAtomCommand } from "../../state/use-atom-command";
import { extractGitGraphActionError } from "./gitGraphHelpers";

export type GitGraphCreateBranchParams = {
  readonly environmentId: string;
  readonly cwd: string;
  readonly startPoint?: string;
  readonly startPointLabel?: string;
};

export function GitGraphCreateBranchSheet(props: StaticScreenProps<GitGraphCreateBranchParams>) {
  const gt = useGT();
  const navigation = useNavigation();
  const environmentId = EnvironmentId.make(props.route.params.environmentId);
  const { cwd, startPoint, startPointLabel } = props.route.params;

  const canCreateBranch = useAtomValue(
    gitGraphEnvironment.createBranch.permissionAtom(environmentId),
  );
  const createBranch = useAtomCommand(gitGraphEnvironment.createBranch, {
    label: "git-graph:create-branch",
    reportFailure: false,
  });

  const [branchName, setBranchName] = useState("");
  const [checkout, setCheckout] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const sanitized = sanitizeNewRefName(branchName);

  const handleSubmit = async () => {
    if (!canCreateBranch || submitting || sanitized.length === 0) return;
    setSubmitting(true);
    setErrorMessage(null);
    const result = await createBranch({
      environmentId,
      input: {
        cwd,
        branchName: sanitized,
        ...(startPoint ? { startPoint } : {}),
        checkout,
      },
    });
    setSubmitting(false);

    const failure = extractGitGraphActionError(result, gt`Could not create branch.`);
    if (failure) {
      if (failure.isDirtyWorkingTree) {
        Dialog.alert(gt`Uncommitted changes`, failure.message);
      } else {
        setErrorMessage(failure.message);
      }
      return;
    }

    if (navigation.isFocused()) {
      navigation.goBack();
    }
  };

  return (
    <FitSheet
      avoidsKeyboard
      header={<SheetHeader title={gt`New branch`} onClose={() => navigation.goBack()} />}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      {startPointLabel ? (
        <View className="rounded-2xl bg-subtle px-3.5 py-2.5">
          <Text className="text-xs text-foreground-muted">
            {gt`Starting from ${{ target: startPointLabel }}`}
          </Text>
        </View>
      ) : null}

      <FormSection title={gt`Branch name`}>
        <FormField
          value={branchName}
          onChangeText={(text) => {
            setBranchName(text);
            if (errorMessage) setErrorMessage(null);
          }}
          placeholder="feature/my-branch"
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus
          returnKeyType="done"
          onSubmitEditing={() => void handleSubmit()}
          accessibilityLabel={gt`Branch name`}
        />
        <ListToggleRow
          label={gt`Checkout after creating`}
          value={checkout}
          onValueChange={setCheckout}
          disabled={submitting}
        />
      </FormSection>

      {errorMessage ? (
        <Text className="px-1 text-sm text-danger-foreground">{errorMessage}</Text>
      ) : null}

      <Button
        icon="plus"
        label={checkout ? gt`Create & checkout` : gt`Create branch`}
        tone="primary"
        fullWidth
        loading={submitting}
        disabled={!canCreateBranch || submitting || sanitized.length === 0}
        onPress={() => void handleSubmit()}
      />
    </FitSheet>
  );
}
