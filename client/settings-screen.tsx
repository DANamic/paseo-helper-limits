import { useCallback, useState } from "react";
import { Text } from "react-native";
import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import type { SettingsState } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { helperLimits, type LimitsSettings } from "../shared/settings.js";
import { parseLimitInput, switchOnDefault, type LimitKey } from "./limit-value.js";

type Ready = Extract<SettingsState<typeof helperLimits.schema>, { status: "ready" }>;

function LimitControl({
  limitKey,
  label,
  description,
  numberValue,
  onValueChange,
  disabled,
}: {
  limitKey: LimitKey;
  label: string;
  description: string;
  numberValue: number | "off";
  onValueChange(value: number | "off"): void;
  disabled: boolean;
}) {
  const [draft, setDraft] = useState(String(numberValue === "off" ? switchOnDefault(limitKey) : numberValue));
  const on = numberValue !== "off";
  const parsed = parseLimitInput(draft);
  const save = useCallback(() => {
    if (parsed !== null) onValueChange(parsed);
  }, [parsed, onValueChange]);
  return (
    <SettingsCard>
      <SettingsSwitch
        label={label}
        value={on}
        disabled={disabled}
        onValueChange={(next) => onValueChange(next ? switchOnDefault(limitKey) : "off")}
      />
      {on ? (
        <>
          <SettingsInput
            label="Maximum"
            initialValue={String(numberValue)}
            placeholder="Whole number, 1 or more"
            disabled={disabled}
            onChangeText={setDraft}
          />
          <SettingsAction
            label={description}
            actionLabel="Save"
            disabled={disabled || parsed === null}
            onPress={save}
          />
        </>
      ) : null}
    </SettingsCard>
  );
}

export function HelperLimitsSettings({ theme }: PluginSurfaceProps) {
  const settings = useSettings(helperLimits);
  const style = { color: theme.colors.foreground } as const;
  const muted = { color: theme.colors.foregroundMuted } as const;
  if (settings.status === "loading") return <Text style={muted}>Loading...</Text>;
  if (settings.status === "invalid") {
    return (
      <SettingsSection title="Helper limits">
        <SettingsCard>
          <Text accessibilityRole="alert" style={style}>
            The stored settings are broken: {settings.error}
          </Text>
          <SettingsAction
            label="The stored values cannot be used"
            actionLabel="Reset to defaults"
            disabled={settings.saving}
            onPress={() => {
              void settings.reset();
            }}
          />
        </SettingsCard>
      </SettingsSection>
    );
  }
  if (settings.status !== "ready") {
    return <Text style={style}>Settings are unavailable: {settings.status === "error" ? settings.error : ""}</Text>;
  }
  const change = (patch: Partial<LimitsSettings>) => {
    void settings.save({ ...settings.values, ...patch }, settings.revision);
  };
  return (
    <SettingsSection title="Helper limits">
      <LimitControl
        key={`maxLiveHelpers-${settings.values.maxLiveHelpers}`}
        limitKey="maxLiveHelpers"
        label="Limit live helpers per agent"
        description="How many live (not archived) helpers one agent may have"
        numberValue={settings.values.maxLiveHelpers === "off" ? "off" : settings.values.maxLiveHelpers}
        disabled={settings.saving}
        onValueChange={(value) => change({ maxLiveHelpers: value })}
      />
      <LimitControl
        key={`maxDepth-${settings.values.maxDepth}`}
        limitKey="maxDepth"
        label="Limit how deep helpers nest"
        description="1 means helpers may not start helpers of their own"
        numberValue={settings.values.maxDepth === "off" ? "off" : settings.values.maxDepth}
        disabled={settings.saving}
        onValueChange={(value) => change({ maxDepth: value })}
      />
      {settings.saveError ? (
        <Text accessibilityRole="alert" style={style}>
          {settings.saveError}
        </Text>
      ) : (
        <Text style={muted}>Both limits can be switched off. Defaults are 5 live helpers and depth 2.</Text>
      )}
    </SettingsSection>
  );
}
