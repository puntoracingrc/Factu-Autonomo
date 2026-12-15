import {
  calculatePanelReport,
  type PanelReport,
  type PanelRequest,
} from "./panel-report";

function createPanelWorker() {
  return new Worker(
    new URL("../workers/panel-report.worker.ts", import.meta.url),
    {
      type: "module",
    },
  );
}

/** One calculation per view. No shared worker, storage, network or write authority. */
export function requestPanelReport(
  request: PanelRequest,
  publish: (result: PanelReport | null) => void,
  createWorker = createPanelWorker,
): () => void {
  let worker: Worker | undefined;
  let closed = false;
  let timer: ReturnType<typeof setTimeout>;

  function stop() {
    clearTimeout(timer);
    worker?.terminate();
    worker = undefined;
    closed = true;
  }

  function finish(result: PanelReport | null) {
    if (closed) return;
    stop();
    publish(result);
  }

  function fallback() {
    if (closed) return;
    clearTimeout(timer);
    worker?.terminate();
    worker = undefined;
    // Older browsers and unavailable worker chunks still use the full checks.
    timer = setTimeout(() => {
      if (closed) return;
      let report: PanelReport;
      try {
        report = calculatePanelReport(request);
      } catch {
        finish(null);
        return;
      }
      finish(report);
    }, 0);
  }

  try {
    worker = createWorker();
    worker.onmessage = ({ data }: MessageEvent<PanelReport>) => {
      if (worker) finish(data);
    };
    worker.onerror = worker.onmessageerror = fallback;
    timer = setTimeout(fallback, 30_000);
    worker.postMessage(request);
  } catch {
    fallback();
  }
  return stop;
}
