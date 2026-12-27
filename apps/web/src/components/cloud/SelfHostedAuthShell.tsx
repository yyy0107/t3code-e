import { T, useGT } from "gt-react";
import { type ReactNode, useEffect, useState } from "react";

import {
  closeSelfHostedAuthDialog,
  selfHostedAuthController,
  useSelfHostedAuthDialogMode,
} from "../../cloud/selfHostedAuth";
import { I18nProvider } from "../../i18n/I18nProvider";
import { AppAtomRegistryProvider } from "../../rpc/atomRegistry";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { SelfHostedSignInFields, useSelfHostedSignInForm } from "./SelfHostedSignInForm";

/** Hydrates self-hosted auth state and hosts the standalone sign-in dialog without loading Clerk. */
export default function SelfHostedAuthShell({ children }: { readonly children: ReactNode }) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hydrates persisted self-hosted auth credentials once on app mount
  useEffect(() => {
    void selfHostedAuthController.hydrate();
  }, []);

  return (
    <>
      {children}
      <I18nProvider>
        <AppAtomRegistryProvider>
          <SelfHostedAuthDialog />
        </AppAtomRegistryProvider>
      </I18nProvider>
    </>
  );
}

function SelfHostedAuthDialog() {
  const mode = useSelfHostedAuthDialogMode();
  const [signInFlowActive, setSignInFlowActive] = useState(false);
  const open = mode === "sign-in";

  if (!open) return null;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !signInFlowActive) closeSelfHostedAuthDialog();
      }}
    >
      <SignInPopup onSignInFlowChange={setSignInFlowActive} />
    </Dialog>
  );
}

function SignInPopup({
  onSignInFlowChange,
}: {
  readonly onSignInFlowChange: (active: boolean) => void;
}) {
  const gt = useGT();
  const form = useSelfHostedSignInForm({
    onSubmittingChange: onSignInFlowChange,
    onSuccess: closeSelfHostedAuthDialog,
  });

  return (
    <DialogPopup className="max-w-md">
      <form className="flex min-h-0 flex-col" onSubmit={(event) => void form.handleSubmit(event)}>
        <DialogHeader>
          <DialogTitle>
            <T>Sign in to T3 Connect</T>
          </DialogTitle>
          <DialogDescription>
            <T>Enter your self-hosted server address and access token.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <SelfHostedSignInFields form={form} />
        </DialogPanel>
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={form.submitting}
            onClick={closeSelfHostedAuthDialog}
          >
            <T>Cancel</T>
          </Button>
          <Button type="submit" disabled={!form.canSubmit}>
            {form.submitting ? gt`Signing in…` : gt`Sign in`}
          </Button>
        </DialogFooter>
      </form>
    </DialogPopup>
  );
}
