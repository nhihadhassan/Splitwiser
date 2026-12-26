import type { Group } from "../types";
import { motifForGroup, type DestinationMotif } from "../utils/destinations";
import { foldText } from "../utils/text";

export type Scene = "beach" | "peaks" | "city" | "home";

/** The colour behind each scene. Dark text stays readable on all of them. */
export const SCENE_COLOR: Record<Scene, string> = { beach: "#ffc917", peaks: "#ffa99c", city: "#aab6ff", home: "#86e0ce" };

const BY_MOTIF: Record<DestinationMotif, Scene> = {
  palm: "beach", volcano: "peaks", "ruins-peak": "peaks", maple: "peaks", "northern-lights": "peaks", safari: "peaks",
  liberty: "city", rooster: "city", tower: "city", colosseum: "city", torii: "city", pyramid: "city", clocktower: "city",
  "opera-house": "city", windmill: "city", cathedral: "city",
};

const BEACH = /\b(beach|praia|coast|coastal|island|ilha|brazil|brasil|rio|copacabana|ipanema|bahia|salvador|florianopolis|lake|sea|surf)\b/;
const PEAKS = /\b(mountains?|hike|hiking|ski|camping|cabin|trek|valley|forest)\b/;

/** A poster for each group, from its icon, its name, then its type. */
export function sceneFor(group: Pick<Group, "name" | "type" | "icon">): Scene {
  if (group.icon) return BY_MOTIF[group.icon] ?? "city";
  const name = foldText(group.name);
  if (BEACH.test(name)) return "beach";
  if (PEAKS.test(name)) return "peaks";
  const motif = motifForGroup(group.name);
  if (motif) return BY_MOTIF[motif];
  return group.type === "home" || group.type === "couple" ? "home" : "city";
}
