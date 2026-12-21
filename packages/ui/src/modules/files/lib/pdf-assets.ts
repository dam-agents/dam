const urls = import.meta.glob<string>(
  [
    "/node_modules/pdfjs-dist/cmaps/*.bcmap",
    "/node_modules/pdfjs-dist/standard_fonts/*.{pfb,ttf}",
    "/node_modules/pdfjs-dist/wasm/{openjpeg,jbig2}.wasm",
  ],
  { eager: true, query: "?url&no-inline", import: "default" },
);

const directories: Readonly<Record<string, string>> = {
  cMapUrl: "cmaps",
  standardFontDataUrl: "standard_fonts",
  wasmUrl: "wasm",
};

/* UNIT_BOUNDARY_DESCRIPTION: the only resources the no-network PDF frame can ask the app for are members of this build's fixed PDF.js asset list. A PDF-supplied name is never appended to a URL. The app supplies bytes, not a URL the frame could change, and caches each asset only for the life of this preview. */
export function pdfAssets() {
  const loaded = new Map<string, Promise<ArrayBuffer>>();
  return async (kind: string, filename: string): Promise<ArrayBuffer> => {
    const directory = Object.prototype.hasOwnProperty.call(directories, kind)
      ? directories[kind]
      : null;
    const key = `/node_modules/pdfjs-dist/${directory}/${filename}`;
    if (!directory || !Object.prototype.hasOwnProperty.call(urls, key)) {
      throw new Error("PDF support resource is not bundled");
    }
    let pending = loaded.get(key);
    if (!pending) {
      const address = new URL(urls[key], window.location.href);
      if (address.origin !== window.location.origin) {
        throw new Error("PDF support resource must be served by the platform");
      }
      pending = fetch(address, {
        redirect: "error",
      }).then(async (response) => {
        if (!response.ok)
          throw new Error("PDF support resource is unavailable");
        return response.arrayBuffer();
      });
      loaded.set(key, pending);
    }
    return (await pending).slice(0);
  };
}

export async function pdfCode() {
  const [library, worker] = await Promise.all([
    import("pdfjs-dist/build/pdf.min.mjs?raw"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?raw"),
  ]);
  return { library: library.default, worker: worker.default };
}
