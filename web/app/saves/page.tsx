"use client";
import "./saves.css";
import { useSearchParams } from "next/navigation";
import { SaveManager } from "@/features/saves/save-manager";

export default function Page() {
  const searchParams = useSearchParams();
  return <SaveManager gameId={searchParams.get("gameId") ?? undefined} />;
}
