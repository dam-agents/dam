import {
  Book,
  type CarbonIconType,
  Chat,
  Gift,
  Help,
  Home,
  LogoSlack,
  Settings,
} from "@carbon/icons-react";

import { useStore } from "../../../store.js";
import { ArtifactIcon } from "../../artifacts/lib/artifact-icon.js";
import { useCommunityUrl, useDocsUrl } from "../../links/api/queries.js";

export interface SidebarLink {
  label: string;
  icon: CarbonIconType;
  href: string;
}

function isSlackUrl(href: string): boolean {
  const host = new URL(href).hostname;
  return host === "slack.com" || host.endsWith(".slack.com");
}

export interface SidebarDestination {
  label: string;
  icon: CarbonIconType;
  active: boolean;
  navigate: () => void;
  /** UNIT_BOUNDARY_DESCRIPTION: outside pages the entry offers in a menu instead of opening a page of the app itself. */
  links?: SidebarLink[];
}

export function useSidebarDestinations() {
  const view = useStore((s) => s.view);
  const setView = useStore((s) => s.setView);
  const navigateToSettings = useStore((s) => s.navigateToSettings);
  const docsUrl = useDocsUrl("home");
  const communityUrl = useCommunityUrl();

  const home: SidebarDestination = {
    label: "Home",
    icon: Home,
    active: view === "home",
    navigate: () => setView("home"),
  };
  const artifacts: SidebarDestination = {
    label: "Artifacts",
    icon: ArtifactIcon,
    active: view === "artifacts",
    navigate: () => setView("artifacts"),
  };
  const starterKits: SidebarDestination = {
    label: "Starter kits",
    icon: Gift,
    active: view === "starter-kits" || view === "starter-kit",
    navigate: () => setView("starter-kits"),
  };
  const helpLinks: SidebarLink[] = [
    ...(docsUrl ? [{ label: "Documentation", icon: Book, href: docsUrl }] : []),
    ...(communityUrl
      ? [
          {
            label: "Ask the community",
            icon: isSlackUrl(communityUrl) ? LogoSlack : Chat,
            href: communityUrl,
          },
        ]
      : []),
  ];
  const help: SidebarDestination[] = helpLinks.length
    ? [
        {
          label: "Help",
          icon: Help,
          active: false,
          navigate: () => {},
          links: helpLinks,
        },
      ]
    : [];
  const settings: SidebarDestination = {
    label: "Settings",
    icon: Settings,
    active: view === "settings",
    navigate: () => navigateToSettings(),
  };

  return {
    home,
    primary: [home, artifacts, starterKits],
    secondary: [...help, settings],
  };
}
