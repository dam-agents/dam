// @ts-check

/** UNIT_BOUNDARY_DESCRIPTION: The opaque PDF frame accepts one document over a private port and paints only its requested page.
 * @typedef {typeof import('pdfjs-dist')} PdfLibrary
 * @typedef {{ page: number, scale: number, generation: number }} RenderRequest
 * @typedef {{ resolve: (data: Uint8Array) => void, reject: (error: Error) => void, timer: number }} AssetRequest
 * @typedef {{
 *   port: MessagePort | null,
 *   task: import('pdfjs-dist').PDFDocumentLoadingTask | null,
 *   worker: import('pdfjs-dist').PDFWorker | null,
 *   parser: Worker | null,
 *   doc: import('pdfjs-dist').PDFDocumentProxy | null,
 *   page: import('pdfjs-dist').PDFPageProxy | null,
 *   renderTask: import('pdfjs-dist').RenderTask | null,
 *   requested: RenderRequest | null,
 *   assets: Map<number, AssetRequest>,
 *   urls: string[],
 *   started: boolean,
 *   stopped: boolean,
 *   rendering: boolean,
 *   generation: number,
 *   nextAssetId: number,
 *   annotationMode: number
 * }} RuntimeState
 * @typedef {{ type: 'loaded', pages: number } | { type: 'rendered' | 'render-limit', page: number, scale: number } | { type: 'size', width: number, height: number } | { type: 'asset', id: number, kind: string, filename: string } | { type: 'error' | 'warning', message: string }} FrameMessage
 */
(() => {
  const MAX_DOCUMENT_BYTES = 50 * 1024 * 1024;
  const MAX_PAGES = 1000;
  const MAX_CANVAS_SIDE = 4096;
  const MAX_PIXELS = MAX_CANVAS_SIDE * MAX_CANVAS_SIDE;
  const MAX_ASSET_BYTES = 16 * 1024 * 1024;
  const MAX_PENDING_ASSETS = 64;
  const ASSET_TIMEOUT_MS = 30_000;
  const PREVIEW_ERROR = "This PDF cannot be previewed.";
  const ASSET_ERROR = "Required PDF preview support data is unavailable.";

  /** UNIT_BOUNDARY_DESCRIPTION: @type {RuntimeState} */
  const state = {
    port: null,
    task: null,
    worker: null,
    parser: null,
    doc: null,
    page: null,
    renderTask: null,
    requested: null,
    assets: new Map(),
    urls: [],
    started: false,
    stopped: false,
    rendering: false,
    generation: 0,
    nextAssetId: 0,
    annotationMode: 0,
  };
  const canvas = document.createElement("canvas");
  canvas.style.cssText =
    "display:none;max-width:100%;height:auto;margin:auto;background:white";

  /** UNIT_BOUNDARY_DESCRIPTION: @param {FrameMessage} message */
  function post(message) {
    if (!state.stopped) state.port?.postMessage(message);
  }

  function dispose() {
    if (state.stopped) return;
    state.stopped = true;
    state.generation += 1;
    state.requested = null;
    state.renderTask?.cancel();
    state.page?.cleanup();
    state.page = null;
    canvas.style.display = "none";
    canvas.width = canvas.height = 0;
    for (const asset of state.assets.values()) {
      window.clearTimeout(asset.timer);
      asset.reject(new Error(ASSET_ERROR));
    }
    state.assets.clear();
    const worker = state.worker;
    if (state.task) {
      void state.task.destroy().then(
        () => worker?.destroy(),
        () => worker?.destroy(),
      );
    } else {
      worker?.destroy();
    }
    state.doc = null;
    state.task = null;
    state.worker = null;
    state.parser?.terminate();
    state.parser = null;
    for (const url of state.urls) URL.revokeObjectURL(url);
    state.urls.length = 0;
    state.port?.close();
    state.port = null;
    window.removeEventListener("message", connect);
  }

  function fail(message = PREVIEW_ERROR) {
    post({ type: "error", message });
    dispose();
  }

  function scriptUrl(source = "") {
    const url = URL.createObjectURL(
      new Blob([source], { type: "text/javascript" }),
    );
    state.urls.push(url);
    return url;
  }

  class PortBinaryDataFactory {
    /** UNIT_BOUNDARY_DESCRIPTION: @param {{ kind: string, filename: string }} request */
    fetch({ kind, filename }) {
      if (
        state.stopped ||
        !state.port ||
        !["cMapUrl", "standardFontDataUrl", "wasmUrl"].includes(kind) ||
        typeof filename !== "string" ||
        filename.length === 0 ||
        filename.length > 256 ||
        state.assets.size >= MAX_PENDING_ASSETS
      ) {
        fail(ASSET_ERROR);
        return Promise.reject(new Error(ASSET_ERROR));
      }
      const id = ++state.nextAssetId;
      /** UNIT_BOUNDARY_DESCRIPTION: @type {Promise<Uint8Array>} */
      const result = new Promise((resolve, reject) => {
        const timer = window.setTimeout(
          () => fail(ASSET_ERROR),
          ASSET_TIMEOUT_MS,
        );
        state.assets.set(id, { resolve, reject, timer });
        post({ type: "asset", id, kind, filename });
      });
      return result;
    }
  }

  /** UNIT_BOUNDARY_DESCRIPTION: @param {ArrayBuffer} data
   * @param {string} librarySource
   * @param {string} workerSource
   */
  async function load(data, librarySource, workerSource) {
    try {
      /** UNIT_BOUNDARY_DESCRIPTION: @type {PdfLibrary} */
      const library = await import(scriptUrl(librarySource));
      if (state.stopped) return;
      library.GlobalWorkerOptions.rendererSrc = "";
      state.parser = new Worker(scriptUrl(`import(${JSON.stringify(scriptUrl(workerSource))});`));
      state.parser.addEventListener("error", () => fail(PREVIEW_ERROR));
      await new Promise((resolve) => state.parser?.addEventListener("message", resolve, { once: true }));
      state.worker = new library.PDFWorker({
        port: state.parser,
        verbosity: library.VerbosityLevel.ERRORS,
      });
      await state.worker.promise;
      if (state.stopped) return;
      state.annotationMode = library.AnnotationMode.ENABLE;
      state.task = library.getDocument({
        data: new Uint8Array(data),
        worker: state.worker,
        BinaryDataFactory: PortBinaryDataFactory,
        useWorkerFetch: false,
        disableWorkerRendering: true,
        enableXfa: false,
        useSystemFonts: false,
        cMapPacked: true,
        useWasm: true,
        stopAtErrors: true,
        maxImageSize: MAX_PIXELS,
        canvasMaxAreaInBytes: MAX_PIXELS * 4,
        enableHWA: false,
        verbosity: library.VerbosityLevel.ERRORS,
      });
      const doc = await state.task.promise;
      if (state.stopped) return;
      if (
        !Number.isInteger(doc.numPages) ||
        doc.numPages < 1 ||
        doc.numPages > MAX_PAGES
      ) {
        fail("This PDF exceeds the preview page limit.");
        return;
      }
      state.doc = doc;
      document.body.style.cssText = "margin:0;background:white";
      document.body.append(canvas);
      post({ type: "loaded", pages: doc.numPages });
    } catch (error) {
      fail(
        error instanceof Error && error.name === "PasswordException"
          ? "Password-protected PDFs cannot be previewed."
          : PREVIEW_ERROR,
      );
    }
  }

  async function renderPending() {
    if (state.rendering) return;
    state.rendering = true;
    try {
      while (state.requested && state.doc && !state.stopped) {
        const request = state.requested;
        state.requested = null;
        state.page?.cleanup();
        state.page = null;
        try {
          const page = await state.doc.getPage(request.page);
          if (state.stopped || request.generation !== state.generation) {
            page.cleanup();
            continue;
          }
          state.page = page;
          const viewport = page.getViewport({ scale: request.scale });
          const width = Math.ceil(viewport.width);
          const height = Math.ceil(viewport.height);
          if (
            !Number.isSafeInteger(width) ||
            !Number.isSafeInteger(height) ||
            width < 1 ||
            height < 1 ||
            width > MAX_CANVAS_SIDE ||
            height > MAX_CANVAS_SIDE ||
            width * height > MAX_PIXELS
          ) {
            post({ type: "render-limit", page: request.page, scale: request.scale });
            continue;
          }
          canvas.width = width;
          canvas.height = height;
          state.renderTask = page.render({
            canvas,
            viewport,
            annotationMode: state.annotationMode,
            background: "rgb(255,255,255)",
          });
          await state.renderTask.promise;
          if (state.stopped || request.generation !== state.generation)
            continue;
          canvas.style.display = "block";
          post({ type: "rendered", page: request.page, scale: request.scale });
          post({ type: "size", width, height });
        } catch {
          if (!state.stopped && request.generation === state.generation)
            fail(PREVIEW_ERROR);
        } finally {
          state.renderTask = null;
          state.page?.cleanup();
        }
      }
    } finally {
      state.rendering = false;
    }
  }

  /** UNIT_BOUNDARY_DESCRIPTION: @param {MessageEvent<unknown>} event */
  function receive(event) {
    if (state.stopped) return;
    const message = event.data;
    if (!message || typeof message !== "object" || !("type" in message)) {
      fail(PREVIEW_ERROR);
      return;
    }
    if (!state.started) {
      state.started = true;
      if (
        message.type !== "load" ||
        !("data" in message) ||
        !(message.data instanceof ArrayBuffer) ||
        message.data.byteLength === 0 ||
        message.data.byteLength > MAX_DOCUMENT_BYTES ||
        !("library" in message) ||
        typeof message.library !== "string" ||
        !message.library ||
        !("worker" in message) ||
        typeof message.worker !== "string" ||
        !message.worker
      ) {
        fail(PREVIEW_ERROR);
        return;
      }
      void load(message.data, message.library, message.worker);
      return;
    }
    if (message.type === "asset-result") {
      if (!("id" in message) || typeof message.id !== "number") return;
      const asset = state.assets.get(message.id);
      if (!asset) return;
      if (
        "error" in message ||
        !("data" in message) ||
        !(message.data instanceof ArrayBuffer) ||
        message.data.byteLength === 0 ||
        message.data.byteLength > MAX_ASSET_BYTES
      ) {
        fail(ASSET_ERROR);
        return;
      }
      state.assets.delete(message.id);
      window.clearTimeout(asset.timer);
      asset.resolve(new Uint8Array(message.data));
      return;
    }
    if (message.type !== "render") return;
    if (
      !state.doc ||
      !("page" in message) ||
      typeof message.page !== "number" ||
      !Number.isInteger(message.page) ||
      message.page < 1 ||
      message.page > state.doc.numPages ||
      !("scale" in message) ||
      typeof message.scale !== "number" ||
      !Number.isFinite(message.scale) ||
      message.scale < 0.5 ||
      message.scale > 2
    ) {
      fail("Invalid PDF preview page or zoom.");
      return;
    }
    state.generation += 1;
    state.requested = {
      page: message.page,
      scale: message.scale,
      generation: state.generation,
    };
    canvas.style.display = "none";
    state.renderTask?.cancel();
    void renderPending();
  }

  /** UNIT_BOUNDARY_DESCRIPTION: @param {MessageEvent<unknown>} event */
  function connect(event) {
    if (
      state.port ||
      state.stopped ||
      event.source !== window.parent ||
      !event.data ||
      typeof event.data !== "object" ||
      !("type" in event.data) ||
      event.data.type !== "pdf-connect" ||
      event.ports.length !== 1
    )
      return;
    window.removeEventListener("message", connect);
    state.port = event.ports[0];
    state.port.onmessage = receive;
    state.port.onmessageerror = () => fail("Message deserialization failed");
    state.port.start();
  }

  window.addEventListener("pagehide", dispose, { once: true });
  window.addEventListener("message", connect);
  window.parent.postMessage({ type: "pdf-ready" }, "*");
})();
