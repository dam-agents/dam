const WIDTH = 24;
const HEIGHT = 16;

/** UNIT_BOUNDARY_DESCRIPTION: how far, on average per colour channel out of 255, a frame must differ from the one before a tab switch to count as the new tab's: a page's own small animations stay below it. */
export const NEW_FRAME_DISTANCE = 8;

/**
 * UNIT_BOUNDARY_DESCRIPTION: a coarse picture of what the browser stream
 * shows right now, read from the stream page's video. The page is the
 * platform's own, served from the app's origin, so its video can be read; a
 * page that cannot be read, or has no picture yet, gives none.
 */
export function frameSignature(
  frame: HTMLIFrameElement | null,
): Uint8ClampedArray | null {
  try {
    const video =
      frame?.contentDocument?.querySelector<HTMLVideoElement>(
        "video#videoStream",
      );
    if (!video || video.videoWidth === 0) return null;
    const canvas = document.createElement("canvas");
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(video, 0, 0, WIDTH, HEIGHT);
    return context.getImageData(0, 0, WIDTH, HEIGHT).data;
  } catch {
    return null;
  }
}

export function frameDistance(
  a: Uint8ClampedArray,
  b: Uint8ClampedArray,
): number {
  if (a.length !== b.length) return Number.POSITIVE_INFINITY;
  let sum = 0;
  let channels = 0;
  for (let i = 0; i < a.length; i += 4)
    for (let c = 0; c < 3; c++) {
      sum += Math.abs((a[i + c] ?? 0) - (b[i + c] ?? 0));
      channels++;
    }
  return channels ? sum / channels : 0;
}
