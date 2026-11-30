import { arConfig } from "@/config/ar";
import { ArViewer } from "@/features/ar-experience/presentation/components/ar-viewer";

export default function DemoArPage() {
  return <ArViewer config={{ targetUrl: "", targetIndex: arConfig.targetIndex, targetImageUrl: arConfig.targetImageUrl, overlay: arConfig.overlay }} backHref="/demo-target" />;
}
