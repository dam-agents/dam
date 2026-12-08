import { t } from "./trpc.js";
import { agentsRouter } from "./modules/agents/router.js";
import { assistantsRouter } from "./modules/assistants/router.js";
import { apiKeysRouter } from "./modules/api-keys/router.js";
import { artifactLibraryRouter } from "./modules/artifact-library/router.js";
import { budgetsRouter } from "./modules/budgets/router.js";
import { loginTestimonialsRouter } from "./modules/login-testimonials/router.js";
import { agentPolicyRouter } from "./modules/agent-policy/router.js";
import { companyPolicyRouter } from "./modules/company-policy/router.js";
import { attentionRouter } from "./modules/attention/router.js";
import { costReviewsRouter } from "./modules/cost-reviews/router.js";
import { securityChecksRouter } from "./modules/security-checks/router.js";
import { approvalsRouter } from "./modules/approvals/router.js";
import { caseStudiesRouter } from "./modules/case-studies/router.js";
import { channelsRouter } from "./modules/channels/router.js";
import { chatFormsRouter } from "./modules/chat-forms/router.js";
import { connectionsRouter } from "./modules/connections/router.js";
import { e2eRouter } from "./modules/e2e/router.js";
import { egressRulesRouter } from "./modules/egress-rules/router.js";
import { webSearchRouter } from "./modules/web-search/router.js";
import { environmentsRouter } from "./modules/environments/router.js";
import { eventsRouter } from "./modules/events/router.js";
import { kbSharesRouter } from "./modules/kb-shares/router.js";
import { operatorRouter } from "./modules/operator/router.js";
import { profilesRouter } from "./modules/profiles/router.js";
import { providerStatusRouter } from "./modules/provider-status/router.js";
import { satellitesRouter } from "./modules/satellites/router.js";
import { linksRouter } from "./modules/links/router.js";
import { featuresRouter } from "./modules/features/router.js";
import { filesRouter } from "./modules/files/router.js";
import { gettingStartedRouter } from "./modules/getting-started/router.js";
import { harnessConfigRouter } from "./modules/harness-config/router.js";
import { schedulesRouter } from "./modules/schedules/router.js";
import { sidebarOrderRouter } from "./modules/sidebar-order/router.js";
import { ownerActivityRouter } from "./modules/owner-activity/router.js";
import { sessionPinsRouter } from "./modules/session-pins/router.js";
import { sessionsRouter } from "./modules/sessions/router.js";
import { skillsRouter } from "./modules/skills/router.js";
import { spendRouter } from "./modules/spend/router.js";
import { starterKitsRouter } from "./modules/starter-kits/router.js";
import { metricsRouter } from "./modules/metrics/router.js";
import { telemetryRouter } from "./modules/telemetry/router.js";
import { templatesRouter } from "./modules/templates/router.js";
import { termsRouter } from "./modules/terms/router.js";
import { usageRouter } from "./modules/usage/router.js";

export const appRouter = t.router({
  templates: templatesRouter,
  agents: agentsRouter,
  assistants: assistantsRouter,
  schedules: schedulesRouter,
  channels: channelsRouter,
  connections: connectionsRouter,
  skills: skillsRouter,
  approvals: approvalsRouter,
  attention: attentionRouter,
  costReviews: costReviewsRouter,
  securityChecks: securityChecksRouter,
  egressRules: egressRulesRouter,
  webSearch: webSearchRouter,
  apps: environmentsRouter,
  starterKits: starterKitsRouter,
  kbShares: kbSharesRouter,
  artifactLibrary: artifactLibraryRouter,
  caseStudies: caseStudiesRouter,
  features: featuresRouter,
  chatForms: chatFormsRouter,
  files: filesRouter,
  gettingStarted: gettingStartedRouter,
  sidebarOrder: sidebarOrderRouter,
  ownerActivity: ownerActivityRouter,
  sessionPins: sessionPinsRouter,
  sessions: sessionsRouter,
  links: linksRouter,
  metrics: metricsRouter,
  telemetry: telemetryRouter,
  terms: termsRouter,
  usage: usageRouter,
  e2e: e2eRouter,
  apiKeys: apiKeysRouter,
  satellites: satellitesRouter,
  harnessConfig: harnessConfigRouter,
  profiles: profilesRouter,
  budgets: budgetsRouter,
  operator: operatorRouter,
  loginTestimonials: loginTestimonialsRouter,
  companyPolicy: companyPolicyRouter,
  agentPolicy: agentPolicyRouter,
  spend: spendRouter,
  providerStatus: providerStatusRouter,
  events: eventsRouter,
});

export type AppRouter = typeof appRouter;

export { markTermsProven } from "./trpc.js";
