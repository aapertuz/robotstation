import { Suspense } from "react";
import { RobotVisualizer } from "@/components/robot-visualizer";
import { getActiveRobotModel } from "@/lib/supabase-model";

async function ActiveRobotStage() {
  const manifest = await getActiveRobotModel("reachy-mini");
  return <RobotVisualizer key={manifest.sha256} manifest={manifest} />;
}

export default function Home() {
  return (
    <Suspense fallback={<div className="fixed inset-0 bg-[#04070d]" aria-hidden="true" />}>
      <ActiveRobotStage />
    </Suspense>
  );
}
