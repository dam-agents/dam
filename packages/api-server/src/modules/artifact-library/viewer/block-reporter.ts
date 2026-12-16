import { ARTIFACT_BLOCKED_TYPE } from "api-server-api";

export const ARTIFACT_BLOCK_REPORTER_BODY = `
(() => {
  let reported = false;
  window.addEventListener("securitypolicyviolation", () => {
    if (reported) return;
    reported = true;
    window.parent.postMessage({ type: ${JSON.stringify(ARTIFACT_BLOCKED_TYPE)} }, "*");
  }, true);
})();
`;

/* UNIT_BOUNDARY_DESCRIPTION: the block reporter of a sealed page. The browser fires `securitypolicyviolation` in the document whose seal policy it enforced: a blocked image or request fires in the artifact's own document, and a blocked attempt to leave fires in the document around it. So the reporter runs in both: in every text kind of artifact page, and in the shell. It posts `artifact.blocked` to the parent once per page load, and the app or the share page shows one line outside the frame. The message carries no address and no count. Page code can fake or hide it, so it decides only whether that line shows, never anything else. */
export const ARTIFACT_BLOCK_REPORTER = `<script>${ARTIFACT_BLOCK_REPORTER_BODY}</script>`;
