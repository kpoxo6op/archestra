"use client";

import { Info } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useMemo, useState } from "react";
import { CopyButton } from "@/components/copy-button";
import Divider from "@/components/divider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useChatOpsStatus } from "@/lib/chatops/chatops.query";
import { useUpdateWhatsAppChatOpsConfig } from "@/lib/chatops/chatops-config.query";
import config from "@/lib/config/config";
import { useConfig, usePublicBaseUrl } from "@/lib/config/config.query";
import { getFrontendDocsUrl } from "@/lib/docs/docs";
import { useAppName } from "@/lib/hooks/use-app-name";
import { ChannelsSection } from "../_components/channels-section";
import { CollapsibleSetupSection } from "../_components/collapsible-setup-section";
import { CredentialField } from "../_components/credential-field";
import { LlmKeySetupStep } from "../_components/llm-key-setup-step";
import { SetupStep } from "../_components/setup-step";
import type { ProviderConfig } from "../_components/types";
import { useTriggerStatuses } from "../_components/use-trigger-statuses";

const whatsappProviderConfig: ProviderConfig = {
  provider: "whatsapp",
  providerLabel: "WhatsApp",
  providerIcon: "/icons/whatsapp.svg",
  webhookPath: "/api/webhooks/chatops/whatsapp",
  docsUrl: getFrontendDocsUrl("platform-whatsapp"),
  slashCommand: "agent picker",
  assignmentHint:
    "Then, assign a default agent to each phone number from the table below or from the agent picker sent in WhatsApp.",
  buildDeepLink: (binding) => `https://wa.me/${binding.channelId}`,
};

type PhoneNumberMapping = {
  phoneNumber: string;
  email: string;
  name?: string;
};

export default function WhatsAppPage() {
  const appName = useAppName();
  const publicBaseUrl = usePublicBaseUrl();
  const { data: configData, isLoading: featuresLoading } = useConfig();
  const { data: chatOpsProviders, isLoading: statusLoading } =
    useChatOpsStatus();
  const updateMutation = useUpdateWhatsAppChatOpsConfig();

  const whatsapp = chatOpsProviders?.find((p) => p.id === "whatsapp");
  const credentials = whatsapp?.credentials as
    | (Record<string, unknown> & {
        phoneNumberMappings?: PhoneNumberMapping[];
      })
    | undefined;

  const savedMappings = useMemo(
    () => credentials?.phoneNumberMappings ?? [],
    [credentials?.phoneNumberMappings],
  );

  const [accessToken, setAccessToken] = useState("");
  const [appSecret, setAppSecret] = useState("");
  const [verifyToken, setVerifyToken] = useState("");
  const [phoneNumberId, setPhoneNumberId] = useState("");
  const [businessAccountId, setBusinessAccountId] = useState("");
  const [graphApiVersion, setGraphApiVersion] = useState("v23.0");
  const [mappingsText, setMappingsText] = useState("");
  const [mappingsDirty, setMappingsDirty] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (mappingsDirty) return;
    setMappingsText(serializePhoneMappings(savedMappings));
  }, [mappingsDirty, savedMappings]);

  const webhookUrl = `${publicBaseUrl}/api/webhooks/chatops/whatsapp`;
  const isLocalDev =
    configData?.features.isQuickstart || config.environment === "development";
  const ngrokDomain = configData?.features.ngrokDomain;
  const setupDataLoading = featuresLoading || statusLoading;
  const { whatsapp: allStepsCompleted } = useTriggerStatuses();

  const hasRequiredCredentials =
    Boolean(accessToken.trim()) &&
    Boolean(appSecret.trim()) &&
    Boolean(verifyToken.trim()) &&
    Boolean(phoneNumberId.trim());
  const canSave = Boolean(whatsapp?.configured) || hasRequiredCredentials;

  const handleSave = async () => {
    setFormError(null);

    let phoneNumberMappings: PhoneNumberMapping[] | undefined;
    try {
      phoneNumberMappings = mappingsDirty
        ? parsePhoneMappings(mappingsText)
        : undefined;
    } catch (error) {
      setFormError(error instanceof Error ? error.message : String(error));
      return;
    }

    const body: {
      enabled: boolean;
      accessToken?: string;
      appSecret?: string;
      verifyToken?: string;
      phoneNumberId?: string;
      businessAccountId?: string;
      graphApiVersion?: string;
      phoneNumberMappings?: PhoneNumberMapping[];
    } = {
      enabled: true,
    };
    if (accessToken.trim()) body.accessToken = accessToken.trim();
    if (appSecret.trim()) body.appSecret = appSecret.trim();
    if (verifyToken.trim()) body.verifyToken = verifyToken.trim();
    if (phoneNumberId.trim()) body.phoneNumberId = phoneNumberId.trim();
    if (businessAccountId.trim()) {
      body.businessAccountId = businessAccountId.trim();
    }
    if (graphApiVersion.trim()) body.graphApiVersion = graphApiVersion.trim();
    if (phoneNumberMappings) body.phoneNumberMappings = phoneNumberMappings;

    const result = await updateMutation.mutateAsync(body);
    if (result?.success) {
      setAccessToken("");
      setAppSecret("");
      setVerifyToken("");
      setPhoneNumberId("");
      setBusinessAccountId("");
      setMappingsDirty(false);
    }
  };

  const handleDisable = async () => {
    setFormError(null);
    await updateMutation.mutateAsync({ enabled: false });
  };

  return (
    <div className="flex flex-col gap-4">
      <CollapsibleSetupSection
        allStepsCompleted={allStepsCompleted}
        isLoading={setupDataLoading}
        providerLabel="WhatsApp"
        docsUrl={getFrontendDocsUrl("platform-whatsapp")}
      >
        {isLocalDev ? (
          <SetupStep
            title={`Make ${appName} reachable from the Internet`}
            description="WhatsApp delivers messages to a public webhook"
            done={!!ngrokDomain}
          >
            {ngrokDomain ? (
              <>
                Ngrok domain{" "}
                <code className="bg-muted px-1 py-0.5 rounded text-xs">
                  {ngrokDomain}
                </code>{" "}
                is configured.
              </>
            ) : (
              <>
                Configure ngrok or deploy to a public URL before enabling the
                webhook.
              </>
            )}
          </SetupStep>
        ) : (
          <div className="flex items-start gap-3 rounded-lg border border-blue-500/30 bg-blue-500/5 px-4 py-3">
            <Info className="h-5 w-5 text-blue-500 shrink-0 mt-0.5" />
            <div className="flex flex-col gap-1">
              <span className="font-medium text-sm">
                WhatsApp webhooks require a public URL
              </span>
              <span className="text-muted-foreground text-xs">
                Meta will call{" "}
                <code className="bg-muted px-1 py-0.5 rounded text-xs">
                  {webhookUrl}
                </code>{" "}
                for verification and inbound messages.
              </span>
            </div>
          </div>
        )}
        <LlmKeySetupStep />
        <SetupStep
          title="Setup WhatsApp"
          description="Connect a Meta WhatsApp Cloud API phone number"
          done={!!whatsapp?.configured}
          ctaLabel={undefined}
        >
          <div className="space-y-4">
            <div className="space-y-2">
              <Label>Webhook URL</Label>
              <div className="relative">
                <pre className="bg-muted rounded-md p-3 pr-10 text-xs whitespace-pre-wrap break-all">
                  {webhookUrl}
                </pre>
                <div className="absolute top-1 right-1">
                  <CopyButton text={webhookUrl} />
                </div>
              </div>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              <Field label="Access Token">
                <Input
                  type="password"
                  value={accessToken}
                  placeholder={credentials?.accessToken ? "Saved" : ""}
                  onChange={(event) => setAccessToken(event.target.value)}
                />
              </Field>
              <Field label="App Secret">
                <Input
                  type="password"
                  value={appSecret}
                  placeholder={credentials?.appSecret ? "Saved" : ""}
                  onChange={(event) => setAppSecret(event.target.value)}
                />
              </Field>
              <Field label="Verify Token">
                <Input
                  type="password"
                  value={verifyToken}
                  placeholder={credentials?.verifyToken ? "Saved" : ""}
                  onChange={(event) => setVerifyToken(event.target.value)}
                />
              </Field>
              <Field label="Phone Number ID">
                <Input
                  value={phoneNumberId}
                  placeholder={String(credentials?.phoneNumberId ?? "")}
                  onChange={(event) => setPhoneNumberId(event.target.value)}
                />
              </Field>
              <Field label="Business Account ID">
                <Input
                  value={businessAccountId}
                  placeholder={String(credentials?.businessAccountId ?? "")}
                  onChange={(event) => setBusinessAccountId(event.target.value)}
                />
              </Field>
              <Field label="Graph API Version">
                <Input
                  value={graphApiVersion}
                  onChange={(event) => setGraphApiVersion(event.target.value)}
                />
              </Field>
            </div>

            <Field label="Phone mappings">
              <Textarea
                className="min-h-28 font-mono text-xs"
                value={mappingsText}
                placeholder="+15551234567,user@example.com,Display Name"
                onChange={(event) => {
                  setMappingsDirty(true);
                  setMappingsText(event.target.value);
                }}
              />
            </Field>

            <div className="flex items-center flex-wrap gap-4">
              <CredentialField
                label="Phone Number ID"
                value={credentials?.phoneNumberId as string | undefined}
              />
              <CredentialField
                label="Business Account ID"
                value={credentials?.businessAccountId as string | undefined}
                optional
              />
              <CredentialField
                label="Graph API"
                value={credentials?.graphApiVersion as string | undefined}
              />
            </div>

            {formError && (
              <p className="text-xs text-destructive">{formError}</p>
            )}

            <div className="flex items-center gap-2">
              <Button
                size="sm"
                disabled={!canSave || updateMutation.isPending}
                onClick={handleSave}
              >
                {updateMutation.isPending ? "Saving..." : "Save"}
              </Button>
              {whatsapp?.configured && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={updateMutation.isPending}
                  onClick={handleDisable}
                >
                  Disable
                </Button>
              )}
            </div>
          </div>
        </SetupStep>
      </CollapsibleSetupSection>

      {allStepsCompleted && (
        <>
          <Divider />
          <ChannelsSection providerConfig={whatsappProviderConfig} />
        </>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <Label>{label}</Label>
      {children}
    </div>
  );
}

function serializePhoneMappings(mappings: PhoneNumberMapping[]): string {
  return mappings
    .map((mapping) =>
      [mapping.phoneNumber, mapping.email, mapping.name]
        .filter(Boolean)
        .join(","),
    )
    .join("\n");
}

function parsePhoneMappings(value: string): PhoneNumberMapping[] {
  if (!value.trim()) return [];

  return value.split(/\r?\n/).flatMap((line, index) => {
    const trimmed = line.trim();
    if (!trimmed) return [];
    const [phoneNumber, email, ...nameParts] = trimmed
      .split(",")
      .map((part) => part.trim());
    if (!phoneNumber || !email) {
      throw new Error(`Phone mapping line ${index + 1} is incomplete.`);
    }
    return {
      phoneNumber,
      email,
      name: nameParts.join(", ").trim() || undefined,
    };
  });
}
