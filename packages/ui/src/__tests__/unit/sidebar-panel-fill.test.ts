import { describe, expect, it } from "vitest";

import {
  openPanelGrow,
  type PanelWeights,
  type SidebarPanel,
} from "../../modules/sessions/lib/sidebar-panels.js";

// TEST_OVERVIEW: The chat sidebar keeps the split the user dragged between Files and Artifacts. When one of them is closed, the other fills the whole column, whatever share it had, and opening the other again brings the dragged split back.

const weights: PanelWeights = { files: 0.62, artifacts: 1.38, processes: 1 };

const panels = (files: boolean, artifacts: boolean): SidebarPanel[] => [
  { id: "files", open: files },
  { id: "artifacts", open: artifacts },
];

describe("openPanelGrow", () => {
  it("lets a panel open alone fill the column even with a small saved share", () => {
    expect(openPanelGrow(panels(true, false), weights, "files")).toBe(1);
  });

  it("keeps the dragged split while both panels are open", () => {
    const open = panels(true, true);
    const files = openPanelGrow(open, weights, "files");
    const artifacts = openPanelGrow(open, weights, "artifacts");
    expect(files + artifacts).toBeCloseTo(2);
    expect(files / artifacts).toBeCloseTo(0.62 / 1.38);
  });

  it("leaves the default even split unchanged", () => {
    const even: PanelWeights = { files: 1, artifacts: 1, processes: 1 };
    expect(openPanelGrow(panels(true, true), even, "files")).toBe(1);
  });

  it("falls back to the default share when no panel is open", () => {
    expect(openPanelGrow(panels(false, false), weights, "files")).toBe(1);
  });
});
