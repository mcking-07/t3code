import { useGT } from "gt-react";
import { PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SettingResetButton, SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

export function UnIgnoreFilesSettings() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["allowIgnoredFiles"]);
  const patterns = mixed ? [] : settings.allowIgnoredFiles;
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);

  const handleAdd = () => {
    const trimmed = input.trim();
    if (!trimmed) {
      setError(gt`Enter a glob pattern.`);
      return;
    }
    if (patterns.includes(trimmed)) {
      setError(gt`That pattern is already added.`);
      return;
    }
    updateSettings({ allowIgnoredFiles: [...patterns, trimmed] });
    setInput("");
    setError(null);
  };

  return (
    <SettingsRow
      serverScoped
      settingKeys={["allowIgnoredFiles"]}
      {...searchableSetting("allow-ignored-files")}
      description={gt`Glob patterns for gitignored files to include in workspace search and @ mentions.`}
      resetAction={
        mixed || patterns.length > 0 ? (
          <SettingResetButton
            ariaLabel={gt`Reset unignore patterns to default`}
            onClick={() => updateSettings({ allowIgnoredFiles: [] })}
          />
        ) : null
      }
      control={
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <Input
            className="w-full sm:w-56"
            value={input}
            onChange={(event) => {
              setInput(event.target.value);
              if (error) setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              handleAdd();
            }}
            // oxlint-disable-next-line t3code/no-untranslated-copy -- example glob pattern
            placeholder={mixed ? gt`Mixed. Adding replaces all.` : "*.env.example"}
            spellCheck={false}
            aria-label={gt`UnIgnore pattern`}
          />
          <Button className="shrink-0" size="xs" variant="outline" onClick={handleAdd}>
            <PlusIcon className="size-3.5" />
            {gt({ context: "verb, adds a glob pattern" })`Add`}
          </Button>
        </div>
      }
    >
      {error ? <p className="pt-2 text-xs text-destructive">{error}</p> : null}
      {patterns.length > 0 ? (
        <div className="max-h-40 overflow-y-auto pt-2 pb-1">
          {patterns.map((pattern) => (
            <div
              key={pattern}
              className="grid min-h-7 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 py-1"
            >
              <code className="min-w-0 truncate text-xs text-foreground/90">{pattern}</code>
              <Button
                size="icon-micro"
                variant="ghost-muted"
                aria-label={gt`Remove ${{ pattern }}`}
                onClick={() =>
                  updateSettings({ allowIgnoredFiles: patterns.filter((p) => p !== pattern) })
                }
              >
                <XIcon className="size-3" />
              </Button>
            </div>
          ))}
        </div>
      ) : null}
    </SettingsRow>
  );
}
