import type { ComputerIconKey } from "../../store/platform-computers.ts";
import { GridIcon, LaptopIcon, MonitorIcon, ServerIcon, type IconProps } from "./icons.tsx";

const icons = { monitor: MonitorIcon, laptop: LaptopIcon, server: ServerIcon, grid: GridIcon };

export function ComputerIcon({ iconKey = "monitor", size = 18, ...props }: IconProps & { iconKey?: ComputerIconKey }) {
  const Icon = icons[iconKey];
  return <Icon size={size} {...props} />;
}
