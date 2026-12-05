import type { GameStatus } from "../types/game";

export const GAME_STATUSES: { key: GameStatus; label: string }[] = [
  { key: "backlog", label: "Backlog" },
  { key: "playing", label: "Playing" },
  { key: "on hold", label: "On hold" },
  { key: "beaten", label: "Beaten" },
  { key: "played", label: "Played" },
  { key: "dropped", label: "Dropped" },
  { key: "mastered", label: "Mastered" },
  { key: "wishlist", label: "Wishlist" },
];
