import type { LintGovernanceReport } from "./types";

const reportsByWorkspace = new Map<string, LintGovernanceReport>();

export function saveLastLintReport(workspaceId: string, report: LintGovernanceReport): void {
  reportsByWorkspace.set(workspaceId, report);
}

export function getLastLintReport(workspaceId: string): LintGovernanceReport | null {
  return reportsByWorkspace.get(workspaceId) ?? null;
}
