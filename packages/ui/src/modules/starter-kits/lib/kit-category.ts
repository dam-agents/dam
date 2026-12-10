import {
  Book,
  type CarbonIconType,
  Category as CategoryIcon,
  Chemistry,
  Code,
  Lightning,
} from "@carbon/icons-react";
import type { StarterKitView } from "api-server-api";

type Category = StarterKitView["category"];

export const CATEGORY_ICON: Record<Category, CarbonIconType> = {
  software: Code,
  productivity: Lightning,
  knowledge: Book,
  research: Chemistry,
  other: CategoryIcon,
};

export const CATEGORY_BADGE_VARIANT: Record<
  Category,
  "accent" | "kit" | "warning" | "success" | "muted"
> = {
  software: "accent",
  productivity: "kit",
  knowledge: "warning",
  research: "success",
  other: "muted",
};
