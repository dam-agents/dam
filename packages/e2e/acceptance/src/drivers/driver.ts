import type { KeySwitchSide } from "api-server-api";

import type { Person } from "../people.js";

export type Surface = "api" | "ui";

export type CliAnswer = "allows" | "refuses";

export interface SessionDriver {
  signIn(person: Person): Promise<void>;
  expectAskedForTerms(person: Person): Promise<void>;
  readTerms(person: Person): Promise<void>;
  expectTermsShown(person: Person): Promise<void>;
  followSignedOut(person: Person, path: string): Promise<void>;
  expectAt(person: Person, path: string): Promise<void>;
  signInCli(person: Person, answer: CliAnswer): Promise<void>;
  expectCliSignedIn(person: Person, signedIn: boolean): Promise<void>;
}

export interface AgentsDriver {
  lookAt(person: Person): Promise<void>;
  expectListed(person: Person, name: string, listed: boolean): Promise<void>;
  makeGeneralAgent(person: Person, alias: string): Promise<void>;
  remove(person: Person, name: string): Promise<void>;
  make(person: Person, name: string): Promise<void>;
  makeSubAgent(person: Person, name: string, parent: string): Promise<void>;
  expectProvider(
    person: Person,
    agentName: string,
    templateId: string,
  ): Promise<void>;
  expectIdle(person: Person, name: string): Promise<void>;
  openSettingsFromAnswer(person: Person, name: string): Promise<void>;
  openOldAddress(person: Person, name: string, section: string): Promise<void>;
  expectSettingsOverChat(
    person: Person,
    name: string,
    section?: string,
  ): Promise<void>;
  expectOwnedBy(person: Person, name: string, owner: Person): Promise<void>;
  describe(person: Person, name: string, description: string): Promise<void>;
  restart(person: Person, name: string): Promise<void>;
  makeRestricted(person: Person, alias: string): Promise<void>;
  expectRestricted(person: Person, name: string): Promise<void>;
  expectNoRestrictedOffer(person: Person): Promise<void>;
}

export interface EditorsDriver {
  name(owner: Person, editor: Person, agentName: string): Promise<void>;
  remove(owner: Person, editor: Person, agentName: string): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: an owner tries to name one more editor, and the outcome is kept for the next step, refused or not. */
  tryToName(owner: Person, editor: Person, agentName: string): Promise<void>;
}

export interface SchedulesDriver {
  make(person: Person, agentName: string, name: string): Promise<void>;
  expectListed(
    owner: Person,
    agentName: string,
    name: string,
    listed: boolean,
  ): Promise<void>;
}

export interface ConnectionsDriver {
  lookAt(person: Person): Promise<void>;
  expectListed(person: Person, name: string, listed: boolean): Promise<void>;
  grant(
    person: Person,
    connectionName: string,
    agentName: string,
  ): Promise<void>;
  expectGrantRefused(person: Person, reason: RegExp): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: a person looks through the connections they could add to an agent. */
  lookForConnectionsToAdd(person: Person, agentName: string): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: a connection the person holds is not among those offered to the restricted agent they looked at. */
  expectNotOffered(
    person: Person,
    connectionName: string,
    agentName: string,
  ): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: an owner tries to let an agent call the tools of an MCP connection that post or change something without asking, and the outcome is kept for the next step, refused or not. */
  tryToAllowWrites(
    person: Person,
    connectionName: string,
    agentName: string,
  ): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: a person takes one connection from an agent that holds it. */
  take(
    person: Person,
    connectionName: string,
    agentName: string,
  ): Promise<void>;
  make(
    person: Person,
    name: string,
    host: string,
    forAgent?: string,
  ): Promise<void>;
  remove(person: Person, name: string): Promise<void>;
  replaceSecret(person: Person, name: string): Promise<void>;
  expectHeld(
    person: Person,
    connectionName: string,
    agentName: string,
    held: boolean,
  ): Promise<void>;
  lookAtAgent(person: Person, agentName: string): Promise<void>;
  takePlatform(person: Person, agentName: string): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: an owner tries to make an agent hold the platform's connection as its owner, and the outcome is kept for the next step, refused or not. */
  tryToHoldPlatformAsOwner(person: Person, agentName: string): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: an owner switches off one thing an agent's own key may do, by the permission its switch turns on, on the agent itself or on its sub-agents; every other switch stays as it was. */
  switchOffOnKey(
    person: Person,
    agentName: string,
    side: KeySwitchSide,
    permission: string,
  ): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: an owner turns on one switch of an agent's own key, by its id, such as letting it make sub-agents; every other switch stays as it was. */
  switchOnKey(
    person: Person,
    agentName: string,
    switchId: string,
  ): Promise<void>;
  expectPlatformHeld(
    person: Person,
    agentName: string,
    asItself: boolean,
  ): Promise<void>;
}

export interface ChatDriver {
  /** UNIT_BOUNDARY_DESCRIPTION: shows a person the session a step opened with `text`, by its address: in the web UI the chat of that session with its answer, and nothing through the API, which has no page to show. */
  openSession(person: Person, name: string, text: string): Promise<void>;
  send(
    person: Person,
    name: string,
    text: string,
    verbatim?: boolean,
  ): Promise<void>;
  expectAnswerWithout(
    person: Person,
    name: string,
    text: string,
  ): Promise<void>;
  expectAnswer(
    person: Person,
    name: string,
    text: string | undefined,
  ): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: the person clicks the link with this text in the agent's last answer. */
  followLink(person: Person, name: string, link: string): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: the agent's last answer shows no picture: the image it names is a link with the image's description as its text. */
  expectImageAsLink(person: Person, name: string, image: string): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: the person is asked whether to open a link and reads its whole address in the question; nothing has opened yet. */
  expectAskedToOpen(person: Person, address: string): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: the PDF is painted on a canvas, not opened in a native viewer; clicking its drawn link activates no action and creates no interactive PDF link. */
  expectReadOnlyPdf(person: Person): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: waits until the chat has had time to load what the answer names, and checks that no request of the person's browser reached the other site. */
  expectNothingReachedOtherSite(person: Person, name: string): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: the person's browser asked the other site for this address, as an ordinary agent's image makes it do. */
  expectLoadedFromOtherSite(
    person: Person,
    name: string,
    address: string,
  ): Promise<void>;
}

export interface EnvironmentDriver {
  set(
    person: Person,
    agentName: string,
    name: string,
    value: string,
  ): Promise<void>;
  remove(person: Person, agentName: string, name: string): Promise<void>;
  expectShown(
    person: Person,
    agentName: string,
    name: string,
    value: string,
  ): Promise<void>;
}

/** UNIT_BOUNDARY_DESCRIPTION: a request an agent makes, as an approval names it: method, host and path. */
export interface EgressRequest {
  method: string;
  host: string;
  path: string;
}

export interface EgressDriver {
  allow(
    person: Person,
    agentName: string,
    method: string,
    host: string,
    pathPattern: string,
  ): Promise<void>;
  expectRule(
    person: Person,
    agentName: string,
    rule: {
      method: string;
      host: string;
      pathPattern: string;
      verdict: string;
    },
    present: boolean,
  ): Promise<void>;
  expectWaiting(
    person: Person,
    agentName: string,
    request: EgressRequest | undefined,
  ): Promise<void>;
  answer(
    person: Person,
    agentName: string,
    verdict: "once" | "always",
  ): Promise<void>;
  openChat(person: Person, agentName: string): Promise<void>;
  expectWaitingInChat(
    person: Person,
    agentName: string,
    request: EgressRequest,
  ): Promise<void>;
  answerOnceInChat(person: Person, agentName: string): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: the waiting approval of that request shows a header the agent sent and the body, which only an approval of a restricted agent's request carries. */
  expectContent(
    person: Person,
    agentName: string,
    request: EgressRequest,
    header: { name: string; value: string },
    body: string,
  ): Promise<void>;
}

export interface AssistantDriver {
  resetOnboarding(person: Person): Promise<void>;
  openChat(person: Person): Promise<void>;
  expectGreeting(
    person: Person,
    greeting: string,
    ideas: string[],
  ): Promise<void>;
  pickIdea(person: Person, label: string): Promise<void>;
  expectComposerHolds(person: Person, text: string): Promise<void>;
}

/** UNIT_BOUNDARY_DESCRIPTION: what an owner sees of a satellite: the machine it runs on, the tools it offers, and whether it takes work. */
interface SatelliteView {
  host: string;
  tools: string[];
  state: "online" | "shutting down";
}

export interface SatellitesDriver {
  lookAt(person: Person): Promise<void>;
  expectListed(
    person: Person,
    name: string,
    view: SatelliteView | undefined,
  ): Promise<void>;
  expectNone(person: Person): Promise<void>;
  grant(person: Person, satellite: string, agentName: string): Promise<void>;
  revoke(person: Person, satellite: string, agentName: string): Promise<void>;
  expectHeld(
    person: Person,
    satellite: string,
    agentName: string,
    held: boolean,
  ): Promise<void>;
  remove(person: Person, satellite: string): Promise<void>;
}

export interface OrderDriver {
  expectAgents(person: Person, names: string[]): Promise<void>;
  move(
    person: Person,
    name: string,
    where: "before" | "after",
    target: string,
  ): Promise<void>;
  openSessions(person: Person, agentName: string): Promise<void>;
  sendIn(
    person: Person,
    agentName: string,
    session: string,
    text: string,
  ): Promise<void>;
  expectSessions(
    person: Person,
    agentName: string,
    texts: string[],
  ): Promise<void>;
}

export interface BrowserDriver {
  open(person: Person, agentName: string): Promise<void>;
  expectNotOffered(person: Person, agentName: string): Promise<void>;
  expectTabs(person: Person, agentName: string, count: number): Promise<void>;
  expectFront(
    person: Person,
    agentName: string,
    title: string | undefined,
  ): Promise<void>;
  expectGone(person: Person, agentName: string, title: string): Promise<void>;
  newTab(person: Person, agentName: string): Promise<void>;
  bringToFront(person: Person, agentName: string, title: string): Promise<void>;
  close(
    person: Person,
    agentName: string,
    title: string | undefined,
  ): Promise<void>;
  goTo(person: Person, agentName: string, url: string): Promise<void>;
}

export interface SessionsDriver {
  expectListed(
    person: Person,
    agentName: string,
    text: string,
    listed: boolean,
  ): Promise<void>;
  remove(person: Person, agentName: string, text: string): Promise<void>;
  expectStillOpen(
    person: Person,
    agentName: string,
    text: string,
  ): Promise<void>;
}

export interface LiveDriver {
  watchAgents(person: Person): Promise<void>;
  expectAgentChanged(
    person: Person,
    agentName: string,
    listed: boolean,
  ): Promise<void>;
}

/** UNIT_BOUNDARY_DESCRIPTION: the address outside the platform that the examples' artifacts reach for. Nothing serves it: the web UI driver answers every request to it itself and counts it, so an example sees whether a page reached it. */
export const OTHER_SITE = "https://elsewhere.example";

export interface ArtifactsDriver {
  expectInLibrary(person: Person, title: string): Promise<void>;
  expectPublishedBy(
    person: Person,
    title: string,
    agentName: string,
  ): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: a person opens an artifact on its own page in the web UI, and every request the page makes to the other site from then on is counted. */
  open(person: Person, title: string): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: waits until the opened artifact has had time to load and to try to leave, and checks that no request of it, nor a move of its frame, reached the other site. */
  expectNothingReachedOtherSite(person: Person, title: string): Promise<void>;
  expectShows(person: Person, title: string, text: string): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: the person sees one line outside the opened artifact that says content was blocked, with the given text. */
  expectBlockedNotice(
    person: Person,
    title: string,
    text: string,
  ): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: waits until the opened artifact has had time to load, and checks that no line about blocked content shows. */
  expectNoBlockedNotice(person: Person, title: string): Promise<void>;
  expectPromptSent(
    person: Person,
    title: string,
    agentName: string,
  ): Promise<void>;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: what a person does and observes in the When and Then steps of examples and journeys, by capability (session, agents, editors, schedules, chat, sessions, live views, environment, egress, assistant, satellites, sidebar order, browser, artifacts, connections), independent of the surface they use. Each surface implements every capability its tagged scenarios reach, and the same feature file runs through each surface as its own Playwright project.
 */
export interface Driver {
  readonly surface: Surface;
  readonly session: SessionDriver;
  readonly agents: AgentsDriver;
  readonly editors: EditorsDriver;
  readonly schedules: SchedulesDriver;
  readonly chat: ChatDriver;
  readonly artifacts: ArtifactsDriver;
  readonly connections: ConnectionsDriver;
  readonly sessions: SessionsDriver;
  readonly environment: EnvironmentDriver;
  readonly egress: EgressDriver;
  readonly assistant: AssistantDriver;
  readonly satellites: SatellitesDriver;
  readonly order: OrderDriver;
  readonly browser: BrowserDriver;
  readonly live: LiveDriver;
}
