/**
 * Setup wizard steps, in the same order as the Settings index. Every step between
 * Welcome and Review renders the form of the matching Settings page.
 */
export type SetupWizardStepId =
  | "welcome"
  | "identity"
  | "network"
  | "routing"
  | "location"
  | "sos"
  | "review";

export interface SetupWizardStep {
  id: SetupWizardStepId;
  label: string;
  /** Optional steps can be passed with their defaults (Routing stays Autonomous). */
  optional?: boolean;
}

export const SETUP_STEPS: SetupWizardStep[] = [
  { id: "welcome", label: "Welcome" },
  { id: "identity", label: "Identity" },
  { id: "network", label: "Network" },
  { id: "routing", label: "Routing", optional: true },
  { id: "location", label: "Location" },
  { id: "sos", label: "SOS" },
  { id: "review", label: "Review" },
];

/** Essential mode asks only for a call sign and SOS; the rest is fixed (see essentialSettingsPatch). */
const ESSENTIAL_STEP_IDS: ReadonlySet<SetupWizardStepId> = new Set(["welcome", "identity", "sos", "review"]);

export function setupStepsFor(mode: "full" | "essential"): SetupWizardStep[] {
  return mode === "essential" ? SETUP_STEPS.filter((step) => ESSENTIAL_STEP_IDS.has(step.id)) : SETUP_STEPS;
}
