import { calculatePanelReport, type PanelRequest } from "../lib/panel-report";

self.onmessage = ({ data }: MessageEvent<PanelRequest>) => {
  self.postMessage(calculatePanelReport(data));
};
