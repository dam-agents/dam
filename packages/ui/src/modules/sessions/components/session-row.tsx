import {
  Download,
  Edit,
  Pen,
  Pin,
  PinFilled,
  Renew,
  Terminal,
  Time,
  TrashCan,
} from "@carbon/icons-react";
import {
  type BackgroundWorkItemView,
  ChannelType,
  SessionMode,
  SessionType,
  type SessionView,
  type SpendSessionRow,
} from "api-server-api";
import { type ReactNode, useCallback, useEffect, useId, useRef } from "react";

import { Badge } from "@/components/ui/badge";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { HOVER_ACTION, HOVER_YIELD } from "@/components/ui/hover-action";
import { RowActionsMenu } from "@/components/ui/row-actions-menu";
import { formatTimestamp, timeAgo } from "@/lib/format-time";
import { cn } from "@/lib/utils";

import { useAgent } from "../../agents/api/queries.js";
import {
  AgentAvatar,
  avatarMood,
} from "../../agents/components/avatar/agent-avatar.js";
import { onboardingBadge } from "../../agents/utils/agent-kind.js";
import { SessionRepositoryBadges } from "../../changes/components/session-repository-badges.js";
import { badgeRepositories } from "../../changes/lib/pull-request-links.js";
import { ConnectionIcon } from "../../connections/components/connection-icon.js";
import {
  amountsLabel,
  sessionSpendTitle,
} from "../../spend/lib/amounts-label.js";
import { KitUpdateSessionTag } from "../../starter-kits/components/kit-update-session-tag.js";
import { useSenderNames } from "../hooks/use-sender-names.js";
import { runTimeLabel } from "../lib/run-time.js";
import { sessionTitleLabel } from "../lib/session-title.js";
import { backgroundWorkLabel } from "./background-work-indicator.js";
import { WorkingDots } from "./working-dots.js";

const MENU_PARTS = {
  dropdown: { Item: DropdownMenuItem, Separator: DropdownMenuSeparator },
  context: { Item: ContextMenuItem, Separator: ContextMenuItem },
};

// UNIT_BOUNDARY_DESCRIPTION: a pointer resting this long on a row reads its history ahead of the click; a pointer sweeping across the list reads nothing.
const PREFETCH_DWELL_MS = 100;

const NO_WORK: readonly BackgroundWorkItemView[] = Object.freeze([]);

interface Props {
  session: SessionView;
  agent?: { name: string; avatar: string | null; disabled?: boolean };
  active: boolean;
  working: boolean;
  needsApproval: boolean;
  unread?: boolean;
  draft?: boolean;
  backgroundWork?: readonly BackgroundWorkItemView[];
  cost?: SpendSessionRow;
  conversation?: ReactNode;
  outsideFilter?: boolean;
  onResume: () => void;
  onPrefetch?: () => void;
  onRename: () => void;
  onDelete: () => void;
  onExportTimeline?: () => void;
  onReloadHistory?: () => void;
  pinned?: boolean;
  onTogglePin?: () => void;
  className?: string;
}

export function SessionRow({
  session: s,
  agent: listedAgent,
  active,
  working,
  needsApproval,
  unread = false,
  draft = false,
  backgroundWork = NO_WORK,
  cost,
  conversation,
  outsideFilter = false,
  onResume,
  onPrefetch,
  onRename,
  onDelete,
  onExportTimeline,
  onReloadHistory,
  pinned = false,
  onTogglePin,
  className,
}: Props) {
  const mainRef = useRef<HTMLButtonElement>(null);
  const startedBy = useSenderNames(s.agentId).otherName(s.startedBy);
  const metaId = useId();
  const badges = badgeRepositories(s.repositories);
  const afterMenu = useRef<(() => void) | null>(null);

  const dwellRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startDwell = useCallback(() => {
    if (!onPrefetch || dwellRef.current) return;
    dwellRef.current = setTimeout(onPrefetch, PREFETCH_DWELL_MS);
  }, [onPrefetch]);
  const endDwell = useCallback(() => {
    if (dwellRef.current) clearTimeout(dwellRef.current);
    dwellRef.current = null;
  }, []);
  useEffect(() => endDwell, [endDwell]);

  const titleLabel = sessionTitleLabel(s);
  const titleClass = !s.title
    ? "text-muted-foreground italic"
    : unread
      ? "font-semibold text-foreground"
      : "font-normal text-foreground";

  const scheduled =
    s.type === SessionType.ScheduleCron ||
    s.type === SessionType.ScheduleOnce ||
    !!s.scheduleId;
  const agent = useAgent(s.agentId);
  const onboarding =
    s.initialization === true && agent ? onboardingBadge(agent) : null;
  const runTime = scheduled ? runTimeLabel(s) : null;
  const costLabel = cost ? amountsLabel(cost.amounts) : null;
  const terminal = s.mode === SessionMode.Terminal;
  const messenger =
    s.type === SessionType.ChannelSlack
      ? ChannelType.Slack
      : s.type === SessionType.ChannelTelegram
        ? ChannelType.Telegram
        : null;

  const menuProps = {
    ...(onTogglePin && { pinned, onTogglePin }),
    ...(onExportTimeline && { onExportTimeline }),
    ...(onReloadHistory && { onReloadHistory }),
    onRename: () => {
      afterMenu.current = onRename;
    },
    onDelete: () => {
      afterMenu.current = onDelete;
    },
  };
  const closeContextMenu = (event: Event) => {
    const act = afterMenu.current;
    if (!act) return;
    afterMenu.current = null;
    event.preventDefault();
    mainRef.current?.focus();
    act();
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          data-testid="session-row"
          data-session-id={s.sessionId}
          data-active={active ? "true" : "false"}
          className={cn(
            "group relative flex items-center gap-1 px-4 py-3 cursor-pointer border-b border-border transition-colors select-none",
            "has-[[data-row-main]:focus-visible]:outline-2 has-[[data-row-main]:focus-visible]:-outline-offset-2 has-[[data-row-main]:focus-visible]:outline-accent",
            active ? "bg-muted" : "hover:bg-muted/60",
            className,
          )}
          onClick={() => onResume()}
          onPointerEnter={startDwell}
          onPointerLeave={endDwell}
          onFocus={onPrefetch}
        >
          <div className="flex-1 min-w-0 flex flex-col gap-0.5">
            <div className="flex items-center gap-1.5">
              <button
                ref={mainRef}
                type="button"
                data-row-main
                title={titleLabel}
                aria-current={active ? "page" : undefined}
                aria-describedby={metaId}
                className="flex min-w-0 items-center gap-1.5 text-left outline-none"
              >
                <span className={`text-sm min-w-0 truncate ${titleClass}`}>
                  {titleLabel}
                </span>
                {onboarding ? (
                  <Badge
                    variant={onboarding.variant}
                    size="sm"
                    className="shrink-0"
                  >
                    {onboarding.label}
                  </Badge>
                ) : (
                  s.initialization === true && (
                    <KitUpdateSessionTag session={s} />
                  )
                )}
              </button>
              <div
                className={cn(
                  "flex shrink-0 items-center gap-1 hover-capable:grid hover-capable:justify-items-end hover-capable:*:[grid-area:1/1]",
                  "ml-auto",
                )}
              >
                <SessionIndicators
                  scheduled={scheduled}
                  terminal={terminal}
                  messenger={messenger}
                  needsApproval={needsApproval}
                  working={working}
                  draft={draft}
                  backgroundWork={backgroundWork}
                  unread={unread}
                />
                <div
                  data-row-actions
                  className={cn(
                    "-mr-1 flex items-center hover-capable:w-0 hover-capable:overflow-hidden hover-capable:group-hover:w-auto hover-capable:has-[:focus-visible]:w-auto hover-capable:has-[[data-state=open]]:w-auto",
                    HOVER_ACTION,
                  )}
                >
                  <RowActionsMenu
                    label="More actions"
                    testId="session-menu-button"
                    dense
                    stopPropagation
                    contentProps={{
                      onClick: (event) => event.stopPropagation(),
                      onCloseAutoFocus: (event) => {
                        const act = afterMenu.current;
                        if (!act) return;
                        afterMenu.current = null;
                        event.preventDefault();
                        mainRef.current?.focus();
                        act();
                      },
                    }}
                  >
                    <SessionMenuItems menu="dropdown" {...menuProps} />
                  </RowActionsMenu>
                </div>
              </div>
            </div>
            <span
              id={metaId}
              className="text-2xs text-muted-foreground truncate"
            >
              {listedAgent && (
                <span data-testid="session-agent">
                  <AgentAvatar
                    name={listedAgent.name}
                    avatar={listedAgent.avatar}
                    size={12}
                    mood={avatarMood(undefined, listedAgent)}
                    className="mr-1 inline-block align-[-2px]"
                  />
                  {listedAgent.name}
                  {" · "}
                </span>
              )}
              <span title={formatTimestamp(s.updatedAt ?? s.createdAt)}>
                {timeAgo(s.updatedAt ?? s.createdAt)}
              </span>
              {startedBy !== null && (
                <span data-testid="session-started-by">
                  {" · "}
                  {startedBy}
                </span>
              )}
              {runTime && (
                <span data-testid="session-run-time">
                  {" · "}
                  {runTime}
                </span>
              )}
              {costLabel && cost && (
                <span
                  className="tabular-nums"
                  data-testid="session-spend"
                  title={sessionSpendTitle(cost)}
                >
                  {" · "}
                  {costLabel}
                </span>
              )}
              {conversation && (
                <>
                  {" · "}
                  {conversation}
                </>
              )}
              {outsideFilter && (
                <span
                  data-testid="session-outside-filter"
                  title="Shown because it is open; it does not match the filter"
                >
                  {" · "}
                  open
                </span>
              )}
            </span>
            {badges.length > 0 && (
              <SessionRepositoryBadges repositories={badges} />
            )}
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent onCloseAutoFocus={closeContextMenu}>
        <SessionMenuItems menu="context" {...menuProps} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

function SessionMenuItems({
  menu,
  pinned = false,
  onTogglePin,
  onExportTimeline,
  onReloadHistory,
  onRename,
  onDelete,
}: {
  menu: keyof typeof MENU_PARTS;
  pinned?: boolean;
  onTogglePin?: (() => void) | undefined;
  onExportTimeline?: (() => void) | undefined;
  onReloadHistory?: (() => void) | undefined;
  onRename: () => void;
  onDelete: () => void;
}) {
  const { Item } = MENU_PARTS[menu];
  return (
    <>
      {onTogglePin && (
        <Item data-testid="session-pin-button" onSelect={onTogglePin}>
          {pinned ? <PinFilled size={14} /> : <Pin size={14} />}
          {pinned ? "Unpin session" : "Pin session"}
        </Item>
      )}
      <Item data-testid="session-rename-button" onSelect={onRename}>
        <Edit size={14} /> Rename session
      </Item>
      {onReloadHistory && (
        <Item
          data-testid="session-reload-history-button"
          onSelect={onReloadHistory}
        >
          <Renew size={14} /> Reload history
        </Item>
      )}
      {onExportTimeline && (
        <Item
          data-testid="session-export-timeline-button"
          onSelect={onExportTimeline}
        >
          <Download size={14} /> Export telemetry
        </Item>
      )}
      <Item
        data-testid="session-delete-button"
        tone="danger"
        onSelect={onDelete}
      >
        <TrashCan size={14} /> Delete session
      </Item>
    </>
  );
}

function SessionIndicators({
  scheduled,
  terminal,
  messenger,
  needsApproval = false,
  working = false,
  draft = false,
  backgroundWork = NO_WORK,
  unread = false,
}: {
  scheduled: boolean;
  terminal: boolean;
  messenger: ChannelType | null;
  needsApproval?: boolean;
  working?: boolean;
  draft?: boolean;
  backgroundWork?: readonly BackgroundWorkItemView[];
  unread?: boolean;
}) {
  const hasBackgroundWork = backgroundWork.length > 0;
  if (
    !scheduled &&
    !terminal &&
    !messenger &&
    !needsApproval &&
    !working &&
    !hasBackgroundWork &&
    !draft &&
    !unread
  )
    return null;
  return (
    <span
      className={cn("flex shrink-0 items-center gap-2.5 pl-2", HOVER_YIELD)}
    >
      {terminal && (
        <Terminal size={16} className="text-foreground" aria-label="Terminal" />
      )}
      {scheduled && (
        <Time size={16} className="text-foreground" aria-label="Scheduled" />
      )}
      {needsApproval ? (
        <IndicatorBox>
          <span
            data-testid="session-approval-dot"
            role="img"
            aria-label="Needs your approval"
            className="w-2 h-2 rounded-full bg-warning"
          />
        </IndicatorBox>
      ) : working ? (
        <IndicatorBox>
          <WorkingDots className="text-accent" title="Working" />
        </IndicatorBox>
      ) : hasBackgroundWork ? (
        <IndicatorBox>
          <WorkingDots
            className="working-dots-slow text-success"
            title={backgroundWorkLabel(backgroundWork)}
          />
        </IndicatorBox>
      ) : draft ? (
        <span
          data-testid="session-draft-marker"
          role="img"
          aria-label="Has a draft"
          title="Has a draft"
          className="inline-flex text-muted-foreground shrink-0"
        >
          <Pen size={16} />
        </span>
      ) : unread ? (
        <span className="sr-only">(unread)</span>
      ) : null}
      {messenger && !working && (
        <ConnectionIcon
          iconSlug={messenger}
          alt={messenger === ChannelType.Slack ? "Slack" : "Telegram"}
          size={16}
          className="shrink-0"
        />
      )}
    </span>
  );
}

function IndicatorBox({ children }: { children: React.ReactNode }) {
  return (
    <span className="flex size-4 shrink-0 items-center justify-center">
      {children}
    </span>
  );
}
